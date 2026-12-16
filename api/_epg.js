import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { loadActiveIptvSourcesEpgMap } from "./_iptv_sources.js";
import { storeGet, storeSet } from "./_store.js";
import { validatePublicUrlAsync } from "./_streamUtils.js";

export const KEY_CUSTOM_EPG_SOURCES = "kibangou_custom_epg_sources";
export const KEY_EPG_META = "kibangou_epg_meta";

const CACHE_DIR = path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", "kibangou_epg_cache");
try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch {}

const XMLTV_CACHE_FILE = path.join(CACHE_DIR, "xmltv_fr_compact_v3.json");
const XMLTV_WEEKLY_CACHE_FILE = path.join(CACHE_DIR, "xmltv_fr_7d_v1.json");
const XMLTV_INTL_CACHE_FILE = path.join(CACHE_DIR, "xmltv_intl_compact_v1.json");
const XMLTV_INTL_WEEKLY_CACHE_FILE = path.join(CACHE_DIR, "xmltv_intl_7d_v1.json");
const CUSTOM_OWN_EPG_CACHE_FILE = path.join(CACHE_DIR, "custom_own_epg_v1.json");
const VAVOO_CACHE_FILE = path.join(CACHE_DIR, "vavoo_epg_compact_v2.json");
const XMLTV_TTL_MS = 3 * 60 * 60_000;
const XMLTV_INTL_TTL_MS = 6 * 60 * 60_000;
const CUSTOM_EPG_TTL_MS = 60 * 60_000;
const VAVOO_TTL_MS = 20 * 60_000;

let memXmltvMap = null;
let memXmltvExp = 0;
let memXmltvWeeklyMap = null;
let memXmltvWeeklyExp = 0;
let memIntlMap = null;
let memIntlExp = 0;
let memIntlWeeklyMap = null;
let memIntlWeeklyExp = 0;
let memCustomOwnMap = null;
let memCustomOwnExp = 0;
let memVavooMap = null;
let memVavooExp = 0;
let inflightXmltv = null;
let inflightIntl = null;
let inflightCustomOwn = null;
let inflightVavoo = null;

const INTL_EPG_FEEDS = [
  { key: "ZA", url: "https://epgshare01.online/epgshare01/epg_ripper_ZA1.xml.gz" },
  { key: "UK", url: "https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz" },
  { key: "US", url: "https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz" }
];
const INTL_KEEP_CHANNEL_RX = /(?:sport|espn|nba|nfl|nhl|mlb|sky\s*sp|tnt\s*sp|bein|dazn|super\s*sport|fox\s*sport|cbs\s*sport|nbc|abc|tsn|ufc|fight|f1|premier|bbc\s*one|bbc\s*two|itv1)/i;

export function normalizeEpgChannelName(raw) {
  return String(raw || "")
    .toLowerCase()
    .replace(/^[a-z]{2,4}\|\s*/i, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(fhd|hd|uhd|4k|sd|hevc|hq|vf|backup|live|onley|only|africa|afrique|pop)\b/gi, " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\+/g, "plus")
    .replace(/[^a-z0-9]+/g, "");
}

function parseXmltvDateToIso(raw) {
  const m = String(raw || "").trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\s*([+-]\d{4})?$/);
  if (!m) return null;
  const [, yr, mo, dy, hr, mn, sc, tz] = m;
  const tzIso = tz ? `${tz.slice(0, 3)}:${tz.slice(3)}` : "Z";
  const d = new Date(`${yr}-${mo}-${dy}T${hr}:${mn}:${sc}${tzIso}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function readDiskJson(filePath, allowStale = false) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (raw && raw.map && (allowStale || raw.expiresAt > Date.now())) return raw.map;
  } catch {}
  return null;
}

function writeDiskJson(filePath, map, ttlMs) {
  try {
    fs.writeFileSync(filePath, JSON.stringify({ expiresAt: Date.now() + ttlMs, map }), "utf8");
  } catch {}
}

async function loadVavooEpgMap() {
  if (memVavooMap && Date.now() < memVavooExp) return memVavooMap;
  const disk = readDiskJson(VAVOO_CACHE_FILE);
  if (disk) {
    memVavooMap = disk;
    memVavooExp = Date.now() + 10 * 60_000;
    return disk;
  }
  if (inflightVavoo) return inflightVavoo;

  inflightVavoo = (async () => {
    const queries = [
      "https://vavoo.top/live/catalog/live/channels.json?filter.country=France",
      "https://vavoo.top/live/catalog/live/channels.json?search=canal",
      "https://vavoo.top/live/catalog/live/channels.json?search=bein",
      "https://vavoo.top/live/catalog/live/channels.json?search=rmc"
    ];
    const out = {};
    const settled = await Promise.allSettled(
      queries.map((u) =>
        fetch(u, {
          headers: { "User-Agent": "Mozilla/5.0", "Accept": "application/json" },
          signal: AbortSignal.timeout(2800)
        }).then((r) => (r.ok ? r.json() : null))
      )
    );
    const nowMs = Date.now();
    for (const s of settled) {
      if (s.status !== "fulfilled" || !Array.isArray(s.value?.items)) continue;
      for (const ch of s.value.items) {
        if (!Array.isArray(ch?.epg) || ch.epg.length === 0) continue;
        const fresh = ch.epg.filter((p) => {
          if (!p?.title || !p?.start || !p?.end) return false;
          const endMs = Date.parse(p.end);
          return !Number.isNaN(endMs) && endMs >= nowMs - 15 * 60_000;
        }).slice(0, 10).map((p) => ({
          title: String(p.title || ""),
          desc: String(p.description || p.desc || "").slice(0, 220),
          start: p.start,
          end: p.end,
          channelDisplay: ch.name || ""
        }));
        if (fresh.length === 0) continue;
        const tvg = String(ch?.ids?.tvg || "").toLowerCase().trim();
        const normName = normalizeEpgChannelName(ch.name);
        if (tvg && !out[`tvg:${tvg}`]) out[`tvg:${tvg}`] = fresh;
        if (normName && !out[`name:${normName}`]) out[`name:${normName}`] = fresh;
      }
    }
    if (Object.keys(out).length > 0) {
      memVavooMap = out;
      memVavooExp = Date.now() + VAVOO_TTL_MS;
      writeDiskJson(VAVOO_CACHE_FILE, out, VAVOO_TTL_MS);
      inflightVavoo = null;
      return out;
    }
    const stale = readDiskJson(VAVOO_CACHE_FILE, true);
    inflightVavoo = null;
    return stale || out;
  })().catch(() => {
    inflightVavoo = null;
    return readDiskJson(VAVOO_CACHE_FILE, true) || {};
  });

  return inflightVavoo;
}

function parseXmltvFeedIntoBuckets(xml, {
  channelNames = new Map(),
  byChanCompact = new Map(),
  byChanWeekly = new Map(),
  keepChannelFn = null,
  maxCompactPerChan = 16,
  maxWeeklyPerChan = 72
} = {}) {
  const chRe = /<channel\s+id="([^"]+)">[\s\S]*?<display-name[^>]*>([^<]+)<\/display-name>/g;
  let m;
  const keptIds = keepChannelFn ? new Set() : null;
  while ((m = chRe.exec(xml)) !== null) {
    const chId = m[1];
    const disp = decodeXmlEntities(m[2]);
    if (keepChannelFn && !keepChannelFn(chId, disp)) continue;
    channelNames.set(chId, disp);
    if (keptIds) keptIds.add(chId);
  }

  const nowMs = Date.now();
  const minMs = nowMs - 2 * 3600_000;
  const maxCompactMs = nowMs + 24 * 3600_000;
  const maxWeeklyMs = nowMs + 7 * 24 * 3600_000;
  const progRe = /<programme\s+([^>]+)>([\s\S]*?)<\/programme>/g;
  while ((m = progRe.exec(xml)) !== null) {
    const attrs = m[1] || "";
    const chId = attrs.match(/\bchannel="([^"]+)"/)?.[1] || "";
    if (!chId || (keptIds && !keptIds.has(chId))) continue;
    const rawStart = attrs.match(/\bstart="([^"]+)"/)?.[1] || "";
    const rawStop = attrs.match(/\bstop="([^"]+)"/)?.[1] || "";
    const startIso = parseXmltvDateToIso(rawStart);
    const stopIso = parseXmltvDateToIso(rawStop);
    if (!startIso || !stopIso) continue;
    const startMs = Date.parse(startIso);
    const stopMs = Date.parse(stopIso);
    if (stopMs < minMs || startMs > maxWeeklyMs) continue;

    const inner = m[2] || "";
    const titleMatch = inner.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (!titleMatch) continue;
    const subMatch = inner.match(/<sub-title[^>]*>([^<]+)<\/sub-title>/i);
    const descMatch = inner.match(/<desc[^>]*>([^<]+)<\/desc>/i);
    const catMatch = inner.match(/<category[^>]*>([^<]+)<\/category>/i);
    const subTxt = subMatch ? decodeXmlEntities(subMatch[1]) : "";
    const descTxt = descMatch ? decodeXmlEntities(descMatch[1]) : "";
    const progObj = {
      title: decodeXmlEntities(titleMatch[1]),
      subTitle: subTxt,
      desc: `${subTxt}${subTxt && descTxt ? " — " : ""}${descTxt}`.slice(0, 260),
      category: catMatch ? decodeXmlEntities(catMatch[1]) : "",
      start: startIso,
      end: stopIso,
      channelDisplay: channelNames.get(chId) || chId
    };

    let wArr = byChanWeekly.get(chId);
    if (!wArr) {
      wArr = [];
      byChanWeekly.set(chId, wArr);
    }
    if (wArr.length < maxWeeklyPerChan) {
      wArr.push(progObj);
    }

    if (startMs <= maxCompactMs) {
      let cArr = byChanCompact.get(chId);
      if (!cArr) {
        cArr = [];
        byChanCompact.set(chId, cArr);
      }
      if (cArr.length < maxCompactPerChan) {
        cArr.push(progObj);
      }
    }
  }
}

function buildIndexedXmltvMap(byChan, channelNames) {
  const out = {};
  for (const [chId, arr] of byChan.entries()) {
    arr.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const tvg = String(chId || "").toLowerCase().trim();
    const disp = channelNames.get(chId) || chId;
    const normDisp = normalizeEpgChannelName(disp);
    const normId = normalizeEpgChannelName(chId.replace(/\.[a-z0-9]{2,4}$/i, ""));
    if (tvg) out[`tvg:${tvg}`] = arr;
    if (normDisp && !out[`name:${normDisp}`]) out[`name:${normDisp}`] = arr;
    if (normId && !out[`name:${normId}`]) out[`name:${normId}`] = arr;
  }
  return out;
}

async function loadXmltvEpgMap(allowBlockingFetch = false, weekly = false) {
  if (weekly && memXmltvWeeklyMap && Date.now() < memXmltvWeeklyExp) return memXmltvWeeklyMap;
  if (!weekly && memXmltvMap && Date.now() < memXmltvExp) return memXmltvMap;
  const targetFile = weekly ? XMLTV_WEEKLY_CACHE_FILE : XMLTV_CACHE_FILE;
  const disk = readDiskJson(targetFile);
  if (disk) {
    if (weekly) {
      memXmltvWeeklyMap = disk;
      memXmltvWeeklyExp = Date.now() + 20 * 60_000;
    } else {
      memXmltvMap = disk;
      memXmltvExp = Date.now() + 20 * 60_000;
    }
    return disk;
  }
  if (!inflightXmltv) {
    inflightXmltv = (async () => {
      try {
        const res = await fetch("https://xmltvfr.fr/xmltv/xmltv_fr.xml.gz", {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(7500)
        });
        if (!res.ok) return { compact: {}, weekly: {} };
        const buf = Buffer.from(await res.arrayBuffer());
        const xml = zlib.gunzipSync(buf).toString("utf8");

        const channelNames = new Map();
        const byChanCompact = new Map();
        const byChanWeekly = new Map();
        parseXmltvFeedIntoBuckets(xml, {
          channelNames,
          byChanCompact,
          byChanWeekly,
          maxCompactPerChan: 16,
          maxWeeklyPerChan: 72
        });

        const outCompact = buildIndexedXmltvMap(byChanCompact, channelNames);
        const outWeekly = buildIndexedXmltvMap(byChanWeekly, channelNames);
        if (Object.keys(outCompact).length > 0) {
          memXmltvMap = outCompact;
          memXmltvExp = Date.now() + XMLTV_TTL_MS;
          writeDiskJson(XMLTV_CACHE_FILE, outCompact, XMLTV_TTL_MS);
        }
        if (Object.keys(outWeekly).length > 0) {
          memXmltvWeeklyMap = outWeekly;
          memXmltvWeeklyExp = Date.now() + XMLTV_TTL_MS;
          writeDiskJson(XMLTV_WEEKLY_CACHE_FILE, outWeekly, XMLTV_TTL_MS);
        }
        return { compact: outCompact, weekly: outWeekly };
      } catch {
        return { compact: {}, weekly: {} };
      } finally {
        inflightXmltv = null;
      }
    })();
  }
  if (allowBlockingFetch) {
    const stale = readDiskJson(targetFile, true) || {};
    const resObj = await Promise.race([
      inflightXmltv,
      new Promise((r) => setTimeout(() => r({ compact: stale, weekly: stale }), 5500))
    ]);
    const map = weekly ? (resObj?.weekly || {}) : (resObj?.compact || {});
    return Object.keys(map).length > 0 ? map : stale;
  }
  return readDiskJson(targetFile, true) || {};
}

async function loadIntlSportsEpgMap(allowBlockingFetch = false, weekly = false) {
  if (weekly && memIntlWeeklyMap && Date.now() < memIntlWeeklyExp) return memIntlWeeklyMap;
  if (!weekly && memIntlMap && Date.now() < memIntlExp) return memIntlMap;
  const targetFile = weekly ? XMLTV_INTL_WEEKLY_CACHE_FILE : XMLTV_INTL_CACHE_FILE;
  const disk = readDiskJson(targetFile);
  if (disk) {
    if (weekly) {
      memIntlWeeklyMap = disk;
      memIntlWeeklyExp = Date.now() + 30 * 60_000;
    } else {
      memIntlMap = disk;
      memIntlExp = Date.now() + 30 * 60_000;
    }
    return disk;
  }
  if (!inflightIntl) {
    inflightIntl = (async () => {
      const channelNames = new Map();
      const byChanCompact = new Map();
      const byChanWeekly = new Map();
      // Téléchargement séquentiel pour garder la RAM basse sur conteneur 512 Mo
      for (const feed of INTL_EPG_FEEDS) {
        try {
          const res = await fetch(feed.url, {
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: AbortSignal.timeout(12000)
          });
          if (!res.ok) continue;
          const buf = Buffer.from(await res.arrayBuffer());
          const xml = zlib.gunzipSync(buf).toString("utf8");
          parseXmltvFeedIntoBuckets(xml, {
            channelNames,
            byChanCompact,
            byChanWeekly,
            keepChannelFn: (id, disp) => INTL_KEEP_CHANNEL_RX.test(`${id} ${disp}`),
            maxCompactPerChan: 16,
            maxWeeklyPerChan: 140
          });
        } catch {}
        const outCompactPartial = buildIndexedXmltvMap(byChanCompact, channelNames);
        const outWeeklyPartial = buildIndexedXmltvMap(byChanWeekly, channelNames);
        if (Object.keys(outCompactPartial).length > 0) {
          memIntlMap = outCompactPartial;
          memIntlExp = Date.now() + XMLTV_INTL_TTL_MS;
          writeDiskJson(XMLTV_INTL_CACHE_FILE, outCompactPartial, XMLTV_INTL_TTL_MS);
        }
        if (Object.keys(outWeeklyPartial).length > 0) {
          memIntlWeeklyMap = outWeeklyPartial;
          memIntlWeeklyExp = Date.now() + XMLTV_INTL_TTL_MS;
          writeDiskJson(XMLTV_INTL_WEEKLY_CACHE_FILE, outWeeklyPartial, XMLTV_INTL_TTL_MS);
        }
      }
      const outCompact = buildIndexedXmltvMap(byChanCompact, channelNames);
      const outWeekly = buildIndexedXmltvMap(byChanWeekly, channelNames);
      inflightIntl = null;
      return { compact: outCompact, weekly: outWeekly };
    })().catch(() => {
      inflightIntl = null;
      return { compact: {}, weekly: {} };
    });
  }
  if (allowBlockingFetch) {
    const resObj = await Promise.race([inflightIntl, new Promise((r) => setTimeout(() => r({ compact: memIntlMap || {}, weekly: memIntlWeeklyMap || {} }), 12000))]);
    return weekly ? (resObj?.weekly || {}) : (resObj?.compact || {});
  }
  return {};
}

const EPG_ALIASES = {
  canalpopcanal: "canalplus",
  canal: "canalplus",
  canalplus: "canalplus",
  canalpremiere: "canalplus",
  canalpluspremiere: "canalplus",
  canalsport: "canalplussport",
  canalsport1: "canalplussport",
  canalsport2: "canalplussport360",
  canalsport3: "canalplusfoot",
  canalsport4: "canalpluslive1",
  canalsport5: "canalpluslive2",
  canalplustvgrandsevenementssportifs: "canalplussport",
  canalplusdirect: "canalplus",
  canalsport360: "canalplussport360",
  canalplussport360: "canalplussport360",
  canalfoot: "canalplusfoot",
  canalgrandecran: "canalplusgrandecran",
  canalkids: "canalpluskids",
  canalpluskids: "canalpluskids",
  canalfamily: "canalpluskids",
  canaldocs: "canalplusdocs",
  canalcinema: "canalpluscinema",
  canalseries: "canalplusseries",
  canalelles: "canalpluselles",
  canalaction: "canalplusaction",
  rmcsport1: "rmcsport1",
  rmcsport2: "rmcsport2",
  dazn1: "dazn1",
  lequipe: "lachainelequipe",
  equipe: "lachainelequipe",
  teletoon: "teletoonplus",
  teletoonplus: "teletoonplus",
  piwi: "piwiplus",
  piwiplus: "piwiplus",
  tiji: "tiji",
  nickelodeon: "nickelodeon",
  cartoonnetwork: "cartoonnetwork",
  planete: "planeteplus",
  planeteplus: "planeteplus",
  planeteaventure: "planeteplusaventure",
  planetepluscrime: "planetepluscrimeinvestigation",
  planetecrime: "planetepluscrimeinvestigation",
  ushuaia: "ushuaiatv",
  ushuaiatv: "ushuaiatv",
  sciencevie: "scienceetvietv",
  sciencevietv: "scienceetvietv",
  sciencesvie: "scienceetvietv",
  histoiretv: "histoire",
  toutelehistoire: "toutelhistoire",
  toutelhistoire: "toutelhistoire",
  novelas: "novelas",
  novelastv: "novelas",
  tv5monde: "tv5monde",
  tivi5monde: "tivi5",
  tivi5mondetv5jeunesse: "tivi5",
  infosportplus: "infosportplus",
  automotolachaine: "automotolachaine",
  m6: "m6",
  tf1: "tf1",
  france2: "france2",
  france3: "france3",
  france4: "france4",
  france5: "france5"
};

async function loadCustomOwnEpgMap(forceReload = false) {
  if (!forceReload && memCustomOwnMap && Date.now() < memCustomOwnExp) return memCustomOwnMap;
  if (!forceReload) {
    const disk = readDiskJson(CUSTOM_OWN_EPG_CACHE_FILE);
    if (disk) {
      memCustomOwnMap = disk;
      memCustomOwnExp = Date.now() + 15 * 60_000;
      return disk;
    }
  }
  if (inflightCustomOwn && !forceReload) return inflightCustomOwn;

  inflightCustomOwn = (async () => {
    const rawList = await storeGet(KEY_CUSTOM_EPG_SOURCES, []);
    const sources = Array.isArray(rawList) ? rawList : [];
    const active = sources.filter((s) => s && s.enabled !== false && s.url);
    if (active.length === 0) {
      memCustomOwnMap = {};
      memCustomOwnExp = Date.now() + CUSTOM_EPG_TTL_MS;
      inflightCustomOwn = null;
      return {};
    }

    const channelNames = new Map();
    const byChanCompact = new Map();
    const byChanWeekly = new Map();
    const updatedSources = [...sources];

    for (let i = 0; i < updatedSources.length; i++) {
      const src = updatedSources[i];
      if (!src || src.enabled === false || !src.url) continue;
      const started = Date.now();
      try {
        const checkedUrl = await validatePublicUrlAsync(src.url).catch(() => null);
        if (!checkedUrl) throw new Error("URL XMLTV refusée (SSRF / non publique)");
        const res = await fetch(checkedUrl, {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(14000)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        const isGz = buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
        const xml = (isGz ? zlib.gunzipSync(buf) : buf).toString("utf8");
        const beforeCh = byChanWeekly.size;
        parseXmltvFeedIntoBuckets(xml, {
          channelNames,
          byChanCompact,
          byChanWeekly,
          maxCompactPerChan: 24,
          maxWeeklyPerChan: 220
        });
        updatedSources[i] = {
          ...src,
          lastLoadedAt: Date.now(),
          lastDurationMs: Date.now() - started,
          mappedChannels: Math.max(0, byChanWeekly.size - beforeCh),
          lastError: ""
        };
      } catch (err) {
        updatedSources[i] = {
          ...src,
          lastDurationMs: Date.now() - started,
          lastError: String(err?.message || "Erreur chargement XMLTV").slice(0, 140)
        };
      }
    }

    await storeSet(KEY_CUSTOM_EPG_SOURCES, updatedSources).catch(() => {});
    const out = buildIndexedXmltvMap(byChanWeekly, channelNames);
    if (Object.keys(out).length > 0) {
      memCustomOwnMap = out;
      memCustomOwnExp = Date.now() + CUSTOM_EPG_TTL_MS;
      writeDiskJson(CUSTOM_OWN_EPG_CACHE_FILE, out, 24 * 60 * 60_000);
    } else {
      const lastGood = readDiskJson(CUSTOM_OWN_EPG_CACHE_FILE);
      if (lastGood) {
        memCustomOwnMap = lastGood;
        memCustomOwnExp = Date.now() + 10 * 60_000;
      }
    }
    inflightCustomOwn = null;
    return memCustomOwnMap || out;
  })().catch(() => {
    inflightCustomOwn = null;
    return readDiskJson(CUSTOM_OWN_EPG_CACHE_FILE) || {};
  });

  return inflightCustomOwn;
}

export async function getCombinedRealEpgMap(allowBlocking = true) {
  const [vavooMap, intlMap, xmltvMap, customIptvMap, customOwnMap] = await Promise.all([
    loadVavooEpgMap().catch(() => ({})),
    loadIntlSportsEpgMap(false, false).catch(() => ({})),
    loadXmltvEpgMap(allowBlocking, false).catch(() => ({})),
    loadActiveIptvSourcesEpgMap().catch(() => ({})),
    loadCustomOwnEpgMap(false).catch(() => ({}))
  ]);
  return { ...vavooMap, ...intlMap, ...xmltvMap, ...customIptvMap, ...customOwnMap };
}

export async function getWeeklyRealEpgMap(allowBlocking = true) {
  const [vavooMap, intlWeeklyMap, xmltvWeeklyMap, customIptvMap, customOwnMap] = await Promise.all([
    loadVavooEpgMap().catch(() => ({})),
    loadIntlSportsEpgMap(false, true).catch(() => ({})),
    loadXmltvEpgMap(allowBlocking, true).catch(() => ({})),
    loadActiveIptvSourcesEpgMap().catch(() => ({})),
    loadCustomOwnEpgMap(false).catch(() => ({}))
  ]);
  return { ...vavooMap, ...intlWeeklyMap, ...xmltvWeeklyMap, ...customIptvMap, ...customOwnMap };
}

export async function getCustomEpgSources() {
  const raw = await storeGet(KEY_CUSTOM_EPG_SOURCES, []);
  return Array.isArray(raw) ? raw : [];
}

export async function saveCustomEpgSource({ id = "", name = "", url = "", enabled = true } = {}) {
  const cleanUrl = String(url || "").trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error("URL XMLTV (.xml ou .xml.gz) invalide.");
  }
  const checked = await validatePublicUrlAsync(cleanUrl).catch(() => null);
  if (!checked) {
    throw new Error("URL XMLTV bloquée pour raison de sécurité (SSRF).");
  }
  const list = await getCustomEpgSources();
  const safeId = id ? String(id).trim() : `epg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const idx = list.findIndex((s) => s && s.id === safeId);
  const prev = idx >= 0 ? list[idx] : {};
  const entry = {
    ...prev,
    id: safeId,
    name: String(name || prev.name || "Guide XMLTV Personnalisé").trim().slice(0, 80),
    url: cleanUrl,
    enabled: Boolean(enabled),
    updatedAt: Date.now()
  };
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  await storeSet(KEY_CUSTOM_EPG_SOURCES, list);
  await loadCustomOwnEpgMap(true).catch(() => {});
  return await getCustomEpgSources();
}

export async function deleteCustomEpgSource(id) {
  const target = String(id || "").trim();
  const list = (await getCustomEpgSources()).filter((s) => s && s.id !== target);
  await storeSet(KEY_CUSTOM_EPG_SOURCES, list);
  memCustomOwnMap = null;
  memCustomOwnExp = 0;
  try { fs.unlinkSync(CUSTOM_OWN_EPG_CACHE_FILE); } catch {}
  await loadCustomOwnEpgMap(true).catch(() => {});
  return list;
}

export async function reloadAllEpgCaches({ scope = "all" } = {}) {
  const started = Date.now();
  if (scope === "all" || scope === "server") {
    memXmltvMap = null; memXmltvExp = 0;
    memXmltvWeeklyMap = null; memXmltvWeeklyExp = 0;
    memIntlMap = null; memIntlExp = 0;
    memIntlWeeklyMap = null; memIntlWeeklyExp = 0;
    memVavooMap = null; memVavooExp = 0;
    for (const f of [XMLTV_CACHE_FILE, XMLTV_WEEKLY_CACHE_FILE, XMLTV_INTL_CACHE_FILE, XMLTV_INTL_WEEKLY_CACHE_FILE, VAVOO_CACHE_FILE]) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
  memCustomOwnMap = null;
  memCustomOwnExp = 0;

  const customMap = await loadCustomOwnEpgMap(true).catch(() => ({}));
  const weekly = scope === "custom" ? customMap : await getWeeklyRealEpgMap(true).catch(() => ({}));
  const channelKeysCount = Object.keys(weekly).filter((k) => k.startsWith("tvg:") || k.startsWith("name:")).length;
  const meta = {
    lastReloadAt: Date.now(),
    durationMs: Date.now() - started,
    mappedChannels: channelKeysCount
  };
  await storeSet(KEY_EPG_META, meta).catch(() => {});
  return { ok: true, ...meta, customSources: await getCustomEpgSources() };
}

export async function getEpgStatusSummary() {
  const [customSources, meta] = await Promise.all([
    getCustomEpgSources(),
    storeGet(KEY_EPG_META, { lastReloadAt: 0, durationMs: 0, mappedChannels: 0 })
  ]);
  const weekly = await getWeeklyRealEpgMap(false).catch(() => ({}));
  const liveCount = Object.keys(weekly).filter((k) => k.startsWith("tvg:") || k.startsWith("name:")).length;
  return {
    lastReloadAt: meta?.lastReloadAt || 0,
    durationMs: meta?.durationMs || 0,
    mappedChannels: liveCount || meta?.mappedChannels || 0,
    builtinFeeds: [
      { id: "fr", name: "Guide TV France 7 Jours", url: "https://xmltvfr.fr/xmltv/xmltv_fr.xml.gz" },
      ...INTL_EPG_FEEDS.map((f) => ({ id: f.key, name: `Sports & International (${f.key})`, url: f.url }))
    ],
    customSources
  };
}

export async function getSingleChannelSchedule(chObj) {
  const weekly = await getWeeklyRealEpgMap(true).catch(() => ({}));
  const matched = findRealEpgForItem(chObj, weekly) || [];
  const nowMs = Date.now();
  let current = null;
  const upcoming = [];
  for (const p of matched) {
    const s = Date.parse(p.start || "");
    const e = Date.parse(p.end || "");
    if (Number.isNaN(s) || Number.isNaN(e)) continue;
    if (!current && s <= nowMs && e > nowMs) {
      current = { ...p, progressPct: Math.min(100, Math.max(0, Math.round(((nowMs - s) / Math.max(1, e - s)) * 100))), remainingMin: Math.max(1, Math.round((e - nowMs) / 60000)) };
    } else if (e > nowMs) {
      upcoming.push(p);
    }
  }
  return {
    nowProgram: current,
    nextPrograms: upcoming.slice(0, 6),
    schedule: matched.slice(0, 80)
  };
}

export function findRealEpgForItem(ch, map) {
  if (!map || !ch) return null;
  const tvg = String(ch?.ids?.tvg || "").toLowerCase().trim();
  if (tvg && map[`tvg:${tvg}`]) return map[`tvg:${tvg}`];

  const candidates = [];
  const norm = normalizeEpgChannelName(ch.name);
  if (norm) {
    candidates.push(norm);
    if (EPG_ALIASES[norm]) candidates.push(EPG_ALIASES[norm]);
    if (norm.includes("canalplus") && norm.includes("sport") && norm.includes("360")) candidates.push("canalplussport360");
    else if (norm.includes("canalplus") && norm.includes("sport")) candidates.push("canalplussport");
    if (norm.includes("canalplus") && norm.includes("foot")) candidates.push("canalplusfoot");
    if (norm.includes("canalplus") && norm.includes("kids")) candidates.push("canalpluskids");
    if (norm.includes("beinsports")) {
      const maxMatch = norm.match(/beinsportsmax(\d+)/);
      const numMatch = norm.match(/beinsports(\d+)/);
      if (maxMatch) candidates.push(`beinsportsmax${maxMatch[1]}`);
      else if (numMatch) candidates.push(`beinsports${numMatch[1]}`);
    }
    if (norm.includes("rmcsport")) {
      const numMatch = norm.match(/rmcsport(\d+)/);
      candidates.push(numMatch ? `rmcsport${numMatch[1]}` : "rmcsport1");
    }
    if (norm.includes("eurosport")) {
      const numMatch = norm.match(/eurosport(\d+)/);
      candidates.push(numMatch ? `eurosport${numMatch[1]}` : "eurosport1");
    }
    if (norm.includes("dazn")) {
      const numMatch = norm.match(/dazn(\d+)/);
      candidates.push(numMatch ? `dazn${numMatch[1]}` : "dazn1");
    }
  }

  for (const cand of candidates) {
    if (map[`name:${cand}`]) return map[`name:${cand}`];
  }
  return null;
}

export async function enrichLiveItemsWithRealEpg(items) {
  if (!Array.isArray(items) || items.length === 0) return items;

  const combined = await getCombinedRealEpgMap(true);
  const nowMs = Date.now();

  const compactMode = items.length > 400;
  return items.map((item) => {
    if (!item || typeof item !== "object") return item;
    const existing = Array.isArray(item.epg)
      ? item.epg.filter((p) => {
          const endMs = Date.parse(p?.end || "");
          return p?.title && !Number.isNaN(endMs) && endMs >= nowMs - 5 * 60_000;
        })
      : [];
    if (existing.length > 0) {
      return { ...item, epg: compactMode ? existing.slice(0, 2) : existing };
    }
    const matched = findRealEpgForItem(item, combined);
    if (matched && matched.length > 0) {
      const fresh = matched.filter((p) => Date.parse(p.end) >= nowMs - 5 * 60_000);
      if (fresh.length > 0) return { ...item, epg: compactMode ? fresh.slice(0, 2) : fresh };
    }
    if (item.epg) {
      const copy = { ...item };
      delete copy.epg;
      return copy;
    }
    return item;
  });
}

const TEAM_SYNONYMS = {
  barcelona: ["barcelone", "barcelona", "barca", "fc barcelone"],
  barca: ["barcelone", "barcelona", "barca", "fc barcelone"],
  "real madrid": ["real madrid"],
  "atletico madrid": ["atletico madrid", "atletico de madrid", "atletico"],
  "paris saint germain": ["paris sg", "paris saint germain", "psg"],
  psg: ["paris sg", "paris saint germain", "psg"],
  marseille: ["marseille", "olympique de marseille"],
  lyon: ["lyon", "olympique lyonnais"],
  lille: ["lille", "losc"],
  monaco: ["monaco", "as monaco"],
  "manchester city": ["manchester city", "man city"],
  "manchester united": ["manchester united", "man utd"],
  liverpool: ["liverpool"],
  arsenal: ["arsenal"],
  chelsea: ["chelsea"],
  tottenham: ["tottenham", "spurs"],
  "bayern munich": ["bayern munich", "bayern"],
  "borussia dortmund": ["dortmund", "borussia dortmund"],
  "bayer leverkusen": ["leverkusen", "bayer leverkusen"],
  "inter milan": ["inter milan", "inter", "internazionale"],
  "ac milan": ["ac milan", "milan"],
  juventus: ["juventus", "juve"],
  napoli: ["naples", "napoli"],
  roma: ["as rome", "as roma", "roma"]
};

function normalizeSearchPhrase(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildTeamSearchTokens(rawTeamName) {
  const clean = normalizeSearchPhrase(rawTeamName)
    .replace(/\b(fc|cf|sc|ac|as|us|cd|ud|rc|rcd|ssc|fk|sk|afc|sv|vfb|1)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return [];

  const tokens = new Set([clean]);
  for (const [key, list] of Object.entries(TEAM_SYNONYMS)) {
    if (clean === key || clean.includes(key) || list.includes(clean)) {
      for (const syn of list) tokens.add(syn);
    }
  }

  const words = clean.split(" ").filter((w) => w.length >= 4 && !["united", "city", "real", "club", "sport", "olympique", "saint"].includes(w));
  for (const w of words) tokens.add(w);
  return [...tokens].filter((t) => t.length >= 3);
}

function textContainsAnyToken(haystackNorm, tokenList) {
  if (!haystackNorm || !tokenList.length) return false;
  for (const tok of tokenList) {
    const escaped = tok.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    if (!escaped) continue;
    const rx = new RegExp(`\\b${escaped}\\b`, "i");
    if (rx.test(haystackNorm)) return true;
  }
  return false;
}

const NON_BROADCAST_SPORT_CHANNEL_RX =
  /\b(cinema|cine|docs?|kids|jeunesse|teletoon|piwi|tiji|gulli|cartoon|boomerang|nickelodeon|disney|histoire|planete|ushuaia|discovery|nat\s*geo|national\s*geo|science|cnbc|bloomberg|musique|music|trace|mtv|series|mangas|comedie|elles|novelas|animaux)\b/i;

/**
 * Croise un match ou événement (home vs away ou mots-clés) avec l'EPG réel de toutes les chaînes actives
 * pour identifier avec précision sur quelle(s) chaîne(s) passe réellement la diffusion.
 */
export function matchChannelsViaRealEpg(eventObj, channelPool, epgMap) {
  if (!eventObj || !Array.isArray(channelPool) || channelPool.length === 0 || !epgMap) return [];

  const homeTokens = [
    ...buildTeamSearchTokens(eventObj.homeFull || ""),
    ...buildTeamSearchTokens(eventObj.home || "")
  ];
  const awayTokens = [
    ...buildTeamSearchTokens(eventObj.awayFull || ""),
    ...buildTeamSearchTokens(eventObj.away || "")
  ];
  const extraKeywords = Array.isArray(eventObj.keywords)
    ? eventObj.keywords.map(normalizeSearchPhrase).filter((k) => k.length >= 3)
    : [];

  const isTeamMatch = homeTokens.length > 0 && awayTokens.length > 0;
  if (!isTeamMatch && extraKeywords.length === 0) return [];

  const evStartMs = eventObj.date ? Date.parse(eventObj.date) : NaN;
  const hasValidTime = !Number.isNaN(evStartMs) && evStartMs > 0;

  const hits = [];
  const seenBaseName = new Set();

  const isSportOrCombat = !eventObj.category || ["football", "sport", "combat"].includes(String(eventObj.category).toLowerCase());

  for (const ch of channelPool) {
    if (!ch || !ch.name) continue;
    if ((isTeamMatch || isSportOrCombat) && NON_BROADCAST_SPORT_CHANNEL_RX.test(ch.name)) continue;
    // Check both EPG attached on channel and global EPG map
    const progs = (Array.isArray(ch.epg) && ch.epg.length > 0)
      ? ch.epg
      : (findRealEpgForItem(ch, epgMap) || []);

    // Also check dedicated PPV / Event channel names (e.g. "FR| DAZN 1: BARCELONA VS REAL MADRID" or "UFC: NGANNOU VS...")
    const normChTitle = normalizeSearchPhrase(ch.name);
    let matchedProg = null;
    let matchConfidence = 0;

    if (isTeamMatch && textContainsAnyToken(normChTitle, homeTokens) && textContainsAnyToken(normChTitle, awayTokens)) {
      matchedProg = { title: ch.name, start: eventObj.date || "" };
      matchConfidence = 98;
    } else if (!isTeamMatch && extraKeywords.length > 0 && textContainsAnyToken(normChTitle, extraKeywords)) {
      matchedProg = { title: ch.name, start: eventObj.date || "" };
      matchConfidence = 92;
    }

    if (!matchedProg && progs.length > 0) {
      for (const p of progs) {
        const pStart = Date.parse(p.start || "");
        const pEnd = Date.parse(p.end || "");
        if (hasValidTime && !Number.isNaN(pStart) && !Number.isNaN(pEnd)) {
          // Programme must overlap [evStart - 60min, evStart + 180min]
          if (pEnd < evStartMs - 30 * 60_000 || pStart > evStartMs + 165 * 60_000) {
            continue;
          }
        }
        const hay = normalizeSearchPhrase(`${p.title || ""} ${p.subTitle || ""} ${p.desc || ""}`);
        if (isTeamMatch) {
          const hOk = textContainsAnyToken(hay, homeTokens);
          const aOk = textContainsAnyToken(hay, awayTokens);
          if (hOk && aOk) {
            matchedProg = p;
            matchConfidence = 96;
            break;
          }
        } else if (extraKeywords.length > 0) {
          let kwHits = 0;
          for (const kw of extraKeywords) {
            if (textContainsAnyToken(hay, [kw])) kwHits++;
          }
          if (kwHits > 0) {
            matchedProg = p;
            matchConfidence = Math.min(95, 70 + kwHits * 12);
            break;
          }
        }
      }
    }

    if (matchedProg) {
      const baseKey = normalizeEpgChannelName(ch.name);
      const sourceBonus = ch.iptvSourceId ? 10 : (ch._healthOnline ? 6 : 0);
      const dedupKey = `${ch.iptvSourceId || "std"}:${baseKey}`;
      if (seenBaseName.has(dedupKey)) continue;
      seenBaseName.add(dedupKey);

      hits.push({
        channel: {
          id: ch.id,
          key: ch.key || ch.id,
          xtreamId: ch.xtreamId || "",
          iptvSourceId: ch.iptvSourceId || "",
          name: ch.name,
          group: ch.group || ch.category || "Direct EPG",
          url: ch.url || "",
          src: ch.src || "easyplay_live",
          logo: ch.logo || ch.images?.logo || "/logo.webp",
          isReference: true,
          epgConfirmed: true,
          epgTitle: matchedProg.title || "",
          epg: progs.slice(0, 24)
        },
        score: matchConfidence + sourceBonus
      });
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, 8).map((h) => h.channel);
}

/**
 * Construit le Guide TV complet sur 7 jours (J+0 à J+6) pour une chaîne ou une recherche transversale.
 */
export async function buildWeeklyEpgGuidePayload({
  channelPool = [],
  channelQuery = "",
  dayOffset = 0,
  searchQuery = "",
  grid = false,
  groupFilter = "",
  limit = 90
} = {}) {
  const weeklyMap = await getWeeklyRealEpgMap(true).catch(() => ({}));
  const nowMs = Date.now();
  const safeDayOffset = Math.max(0, Math.min(6, Number.parseInt(dayOffset, 10) || 0));

  const dayWindows = [];
  for (let d = 0; d < 7; d++) {
    const baseDate = new Date(nowMs + d * 86_400_000);
    const y = baseDate.getUTCFullYear();
    const m = baseDate.getUTCMonth();
    const day = baseDate.getUTCDate();
    const startMs = Date.UTC(y, m, day, 0, 0, 0, 0);
    const endMs = startMs + 86_400_000;
    const dateKey = `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    dayWindows.push({
      dayOffset: d,
      dateKey,
      startMs,
      endMs
    });
  }

  const directory = [];
  const seenDirKeys = new Set();

  const fallbackDirectory = [];
  for (const ch of Array.isArray(channelPool) ? channelPool : []) {
    if (!ch?.name) continue;
    const norm = normalizeEpgChannelName(ch.name);
    const matched = findRealEpgForItem(ch, weeklyMap) || (Array.isArray(ch.epg) ? ch.epg : []);
    const dedupKey = `${ch.id || ""}:${norm}`;
    if (seenDirKeys.has(dedupKey)) continue;
    seenDirKeys.add(dedupKey);
    const currentProg = matched?.find((p) => {
      const s = Date.parse(p.start || "");
      const e = Date.parse(p.end || "");
      return s && e && s <= nowMs && e > nowMs;
    }) || matched?.find((p) => Date.parse(p.end || "") > nowMs) || matched?.[0] || null;
    const entry = {
      id: ch.id || norm,
      name: ch.name,
      norm,
      channelNumber: ch.channelNumber || null,
      group: ch.group || ch.category || "Live TV",
      logo: ch.logo || ch.images?.logo || "/logo.webp",
      url: ch.url || "",
      nowTitle: currentProg?.title || "",
      totalPrograms: Array.isArray(matched) ? matched.length : 0,
      _progs: Array.isArray(matched) ? matched : []
    };
    if (entry._progs.length > 0) directory.push(entry);
    else if (fallbackDirectory.length < 60) fallbackDirectory.push(entry);
  }

  // Compléter avec les chaînes majeures & sportives (FR + International UK/US/Afrique) triées par priorité
  const extraEntries = Object.entries(weeklyMap)
    .filter(([k, progs]) => (k.startsWith("tvg:") || k.startsWith("name:")) && Array.isArray(progs) && progs.length > 0)
    .sort((a, b) => {
      const scoreEntry = ([key, arr]) => {
        const label = `${key} ${arr[0]?.channelDisplay || ""}`;
        let sc = 0;
        if (/\b(sport|bein|rmc\s*sport|canal\+?\s*(?:sport|foot)|dazn|eurosport|equipe|espn|nba|nfl|nhl|sky\s*sport|tnt\s*sport|supersport)\b/i.test(label)) sc += 30;
        if (/\.(uk|za|us2|ca2)$/i.test(key)) sc += 15;
        if (/\b(tf1|france\s*[2345]|m6|arte|w9|tmc|bfm)\b/i.test(label)) sc += 12;
        return sc;
      };
      return scoreEntry(b) - scoreEntry(a);
    });

  for (const [k, progs] of extraEntries) {
    const disp = String(progs[0]?.channelDisplay || k.replace(/^(?:tvg|name):/, "")).trim();
    const norm = normalizeEpgChannelName(disp);
    if (!norm) continue;
    const already = directory.some((d) => d.norm === norm || EPG_ALIASES[d.norm] === norm);
    if (already) continue;
    if (seenDirKeys.has(`xml:${norm}`)) continue;
    seenDirKeys.add(`xml:${norm}`);
    const currentProg = progs.find((p) => {
      const s = Date.parse(p.start || "");
      const e = Date.parse(p.end || "");
      return s && e && s <= nowMs && e > nowMs;
    }) || progs.find((p) => Date.parse(p.end || "") > nowMs) || progs[0];
    directory.push({
      id: `xmltv:${norm}`,
      name: disp,
      norm,
      group: /\.(uk|us2|za|ca2|es)$/i.test(k) ? "Guide Sports & International" : "Guide France",
      logo: "/logo.webp",
      url: "",
      nowTitle: currentProg?.title || "",
      totalPrograms: progs.length,
      _progs: progs
    });
    if (directory.length >= 260) break;
  }

  if (directory.length < 30 && fallbackDirectory.length > 0) {
    for (const fb of fallbackDirectory) {
      if (directory.length >= 60) break;
      if (!directory.some((d) => d.norm === fb.norm)) {
        directory.push(fb);
      }
    }
  }

  const qSearch = normalizeSearchPhrase(searchQuery || "");
  if (qSearch.length >= 2) {
    const searchHits = [];
    for (const d of directory) {
      for (const p of d._progs) {
        const stopMs = Date.parse(p.end || "");
        if (!Number.isNaN(stopMs) && stopMs < nowMs - 30 * 60_000) continue;
        const hay = normalizeSearchPhrase(`${d.name} ${p.title || ""} ${p.subTitle || ""} ${p.desc || ""} ${p.category || ""}`);
        if (!hay.includes(qSearch)) continue;
        searchHits.push({
          channelId: d.id,
          channelName: d.name,
          channelLogo: d.logo,
          channelUrl: d.url,
          title: p.title,
          subTitle: p.subTitle || "",
          desc: p.desc || "",
          category: p.category || "",
          start: p.start,
          end: p.end,
          isLiveNow: Date.parse(p.start) <= nowMs && Date.parse(p.end) > nowMs
        });
      }
    }
    searchHits.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    return {
      ok: true,
      mode: "search",
      search: searchQuery,
      days: dayWindows.map(({ dayOffset: idx, dateKey }) => ({ dayOffset: idx, dateKey })),
      channels: directory.slice(0, 220).map(({ _progs, ...rest }) => rest),
      programs: searchHits.slice(0, 120)
    };
  }

  const qChanNorm = normalizeEpgChannelName(channelQuery || "");
  const qChanRaw = String(channelQuery || "").trim().toLowerCase();
  const aliasChan = EPG_ALIASES[qChanNorm] || "";
  let selected =
    directory.find((d) => String(d.id || "").toLowerCase() === qChanRaw) ||
    directory.find((d) => d.norm === qChanNorm || (aliasChan && d.norm === aliasChan)) ||
    directory.find((d) => qChanNorm && (d.norm.includes(qChanNorm) || qChanNorm.includes(d.norm))) ||
    directory[0] ||
    null;

  const dayWin = dayWindows[safeDayOffset] || dayWindows[0];

  if (grid) {
    const qGrid = normalizeSearchPhrase(searchQuery || "");
    const gFilterNorm = normalizeSearchPhrase(groupFilter || "");
    const groupsSet = new Set();
    for (const d of directory) {
      if (d.group) groupsSet.add(d.group);
    }

    const filteredDirs = directory.filter((d) => {
      if (gFilterNorm && gFilterNorm !== "all" && gFilterNorm !== "tout" && gFilterNorm !== "toutes") {
        if (normalizeSearchPhrase(d.group) !== gFilterNorm && !normalizeSearchPhrase(d.name).includes(gFilterNorm)) {
          return false;
        }
      }
      if (!qGrid || qGrid.length < 2) return true;
      if (normalizeSearchPhrase(d.name).includes(qGrid)) return true;
      return d._progs.some((p) => {
        const s = Date.parse(p.start || "");
        const e = Date.parse(p.end || "");
        if (Number.isNaN(s) || Number.isNaN(e) || e <= dayWin.startMs || s >= dayWin.endMs) return false;
        return normalizeSearchPhrase(`${p.title || ""} ${p.category || ""} ${p.subTitle || ""}`).includes(qGrid);
      });
    });

    const maxRows = Math.max(10, Math.min(120, Number(limit) || 90));
    const gridChannels = filteredDirs.slice(0, maxRows).map((d) => {
      const progs = d._progs
        .map((p) => {
          const s = Date.parse(p.start || "");
          const e = Date.parse(p.end || "");
          if (Number.isNaN(s) || Number.isNaN(e) || e <= dayWin.startMs || s >= dayWin.endMs) return null;
          return {
            title: p.title,
            subTitle: p.subTitle || "",
            desc: p.desc || "",
            category: p.category || "",
            start: p.start,
            end: p.end,
            startMs: s,
            endMs: e,
            isLiveNow: s <= nowMs && e > nowMs,
            isPast: e <= nowMs
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.startMs - b.startMs);

      return {
        id: d.id,
        name: d.name,
        channelNumber: d.channelNumber || null,
        group: d.group || "Live TV",
        logo: d.logo || "/logo.webp",
        url: d.url || "",
        nowTitle: d.nowTitle || "",
        programs: progs
      };
    });

    return {
      ok: true,
      mode: "grid",
      nowMs,
      dayOffset: safeDayOffset,
      dayStartMs: dayWin.startMs,
      dayEndMs: dayWin.endMs,
      days: dayWindows.map(({ dayOffset: idx, dateKey }) => ({ dayOffset: idx, dateKey })),
      groups: Array.from(groupsSet),
      totalMatching: filteredDirs.length,
      channels: gridChannels
    };
  }

  const dayCounts = dayWindows.map((dw) => {
    if (!selected) return { dayOffset: dw.dayOffset, dateKey: dw.dateKey, count: 0 };
    const count = selected._progs.filter((p) => {
      const s = Date.parse(p.start || "");
      const e = Date.parse(p.end || "");
      return !Number.isNaN(s) && !Number.isNaN(e) && e > dw.startMs && s < dw.endMs;
    }).length;
    return { dayOffset: dw.dayOffset, dateKey: dw.dateKey, count };
  });

  const dayPrograms = selected
    ? selected._progs
        .filter((p) => {
          const s = Date.parse(p.start || "");
          const e = Date.parse(p.end || "");
          return !Number.isNaN(s) && !Number.isNaN(e) && e > dayWin.startMs && s < dayWin.endMs;
        })
        .map((p) => {
          const s = Date.parse(p.start || "");
          const e = Date.parse(p.end || "");
          return {
            title: p.title,
            subTitle: p.subTitle || "",
            desc: p.desc || "",
            category: p.category || "",
            start: p.start,
            end: p.end,
            isLiveNow: s <= nowMs && e > nowMs,
            isPast: e <= nowMs
          };
        })
    : [];

  return {
    ok: true,
    mode: "channel",
    dayOffset: safeDayOffset,
    days: dayCounts,
    selectedChannel: selected
      ? {
          id: selected.id,
          name: selected.name,
          group: selected.group,
          logo: selected.logo,
          url: selected.url,
          nowTitle: selected.nowTitle
        }
      : null,
    channels: directory.slice(0, 260).map(({ _progs, ...rest }) => rest),
    programs: dayPrograms
  };
}
