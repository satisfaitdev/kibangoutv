import fs from "node:fs";
import path from "node:path";
import { fetchEasyplayLiveCatalog } from "./easyplay.js";
import { storeGet, storeSet } from "./_store.js";
import {
  KEY_CHANNEL_HEALTH,
  KEY_DISABLED_CHANNELS,
  ensureXtreamCategoryHydrated,
  getChannelsForIptvSource,
  getIptvCategoriesTree,
  getSeriesForIptvSource,
  getVodForIptvSource,
  isAdultIptvContent,
  listIptvSourcesRaw,
  sanitizeIptvSourceForAdmin
} from "./_iptv_sources.js";

let VUMA_LIVE_MEM_CACHE = { ts: 0, items: [] };

export function clearVumaLiveMemCache() {
  VUMA_LIVE_MEM_CACHE = { ts: 0, items: [] };
}

export async function fetchVumaLiveCatalog(countryFilter = "") {
  const now = Date.now();
  const filterByQuery = (list, q) => {
    const cf = String(q || "").toLowerCase().trim();
    if (!cf || cf === "all" || cf === "tout" || cf === "toutes") return list;
    return list.filter((ch) => {
      const hay = `${ch.group || ""} ${ch.category || ""} ${ch.name || ""}`.toLowerCase();
      return hay.includes(cf);
    });
  };

  if (VUMA_LIVE_MEM_CACHE.items.length > 0 && now - VUMA_LIVE_MEM_CACHE.ts < 15 * 60_000) {
    return filterByQuery(VUMA_LIVE_MEM_CACHE.items, countryFilter);
  }

  try {
    let rawIndex = null;
    for (const idxUrl of [
      "https://www2.vavoo.to/live2/index",
      "https://vavoo.to/live2/index",
      "https://vavoo.top/live2/index"
    ]) {
      try {
        const res = await fetch(idxUrl, {
          headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
          signal: AbortSignal.timeout(5500)
        });
        if (!res.ok) continue;
        const parsed = await res.json();
        if (Array.isArray(parsed) && parsed.length > 500) {
          rawIndex = parsed;
          break;
        }
      } catch {}
    }

    const seen = new Set();
    const out = [];
    if (Array.isArray(rawIndex) && rawIndex.length > 0) {
      for (let i = 0; i < rawIndex.length; i++) {
        const ch = rawIndex[i];
        if (!ch || !ch.name || !ch.url) continue;
        const urlStr = String(ch.url).trim();
        const m = urlStr.match(/\/play\d*\/([^/?#.]+)/i);
        const chId = m ? `vavoo:${m[1]}` : `vavoo:idx_${i}`;
        if (seen.has(chId)) continue;
        seen.add(chId);
        const grp = String(ch.group || "Live TV").trim();
        let logo = String(ch.logo || "").trim();
        if (logo.startsWith("/")) logo = `https://www2.vavoo.to${logo}`;
        out.push({
          id: chId,
          name: String(ch.name).trim(),
          type: "live",
          group: grp,
          category: grp,
          countries: grp ? [grp] : [],
          tvgId: ch.tvg_id || "",
          logo,
          url: urlStr,
          providerName: "Vuma Live"
        });
      }
    }

    if (out.length === 0) {
      const urls = [
        "https://vavoo.top/live/catalog/live/channels.json?filter.country=France",
        "https://vavoo.top/live/catalog/live/channels.json?filter.country=United+Kingdom",
        "https://vavoo.top/live/catalog/live/channels.json?filter.country=United+States"
      ];
      const settled = await Promise.allSettled(
        urls.map((u) => fetch(u, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(4500) }).then((r) => (r.ok ? r.json() : null)))
      );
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
    }

    if (out.length > 0) {
      VUMA_LIVE_MEM_CACHE = { ts: now, items: out };
    }
    return filterByQuery(out, countryFilter);
  } catch {
    return filterByQuery(VUMA_LIVE_MEM_CACHE.items || [], countryFilter);
  }
}

export const KEY_PROVIDERS_CONFIG = "kibangou_providers_config";
export const KEY_CATEGORIES_CONFIG = "kibangou_categories_config";
export const KEY_CHANNEL_LINEUP = "kibangou_channel_lineup";
export const KEY_CHANNEL_NUMBERS = "kibangou_fixed_channel_numbers";
export const KEY_CHANNEL_OVERRIDES = "kibangou_channel_overrides";
export const KEY_STREAM_QUARANTINE = "kibangou_stream_quarantine";
export const KEY_STREAMING_SETTINGS = "kibangou_streaming_settings";

export const DEFAULT_PROVIDERS_STATE = Object.freeze({
  vuma_vavoo: {
    id: "vuma_vavoo",
    name: "Vuma / Vavoo (Live & VOD)",
    kind: "builtin",
    category: "Live & VOD",
    description: "Résolution de secours Live TV & sources VOD Vuma/Vavoo",
    enabled: true
  },
  easyplay: {
    id: "easyplay",
    name: "EasyPlay Xtream (Live & Sports)",
    kind: "builtin",
    category: "Live TV & Sports",
    description: "Catalogue dynamique de chaînes Live TV et événements sportifs",
    enabled: true
  },
  local_bouquets: {
    id: "local_bouquets",
    name: "Bouquets Canal+ Congo, beIN & Locales",
    kind: "builtin",
    category: "Live TV",
    description: "Chaînes locales Congo-Brazzaville, RDC, Afrique & Canal+ Congo",
    enabled: true
  },
  movibox: {
    id: "movibox",
    name: "MoviBox (Films & Séries VOD)",
    kind: "builtin",
    category: "VOD Films & Séries",
    description: "Catalogue principal Films, Séries VF/VOSTFR et Dramas",
    enabled: true
  },
  mobikora: {
    id: "mobikora",
    name: "Mobikora (Directs Matchs)",
    kind: "builtin",
    category: "Sports Direct",
    description: "Couverture supplémentaire en direct sur les affiches football",
    enabled: true
  },
  koraarena: {
    id: "koraarena",
    name: "Source Directs Sport 1",
    kind: "builtin",
    category: "Sports Direct",
    description: "Programme des matchs du jour et flux directs HLS gratuits",
    enabled: true
  },
  koorallc: {
    id: "koorallc",
    name: "Source Directs Sport 2 (HD)",
    kind: "builtin",
    category: "Sports Direct",
    description: "Flux directs multi-serveurs CDN pour les affiches football du jour",
    enabled: true
  },
  adult_addon: {
    id: "adult_addon",
    name: "Addon Adulte +18 (Chaînes & VOD +18)",
    kind: "addon",
    category: "Adulte +18",
    description: "Catalogue réservé VIP +18 (désactivable globalement en 1 clic)",
    enabled: true
  }
});

let memProvidersCache = { ts: 0, map: null };
let memCategoriesCache = { ts: 0, cfg: null };

export async function getProvidersConfigMap() {
  if (memProvidersCache.map && Date.now() - memProvidersCache.ts < 15_000) {
    return memProvidersCache.map;
  }
  const saved = (await storeGet(KEY_PROVIDERS_CONFIG, {})) || {};
  const merged = {};
  for (const [k, def] of Object.entries(DEFAULT_PROVIDERS_STATE)) {
    const ov = saved[k] && typeof saved[k] === "object" ? saved[k] : {};
    merged[k] = {
      ...def,
      enabled: ov.enabled !== undefined ? Boolean(ov.enabled) : def.enabled,
      updatedAt: ov.updatedAt || 0
    };
  }
  memProvidersCache = { ts: Date.now(), map: merged };
  return merged;
}

export async function isProviderEnabled(providerId) {
  const map = await getProvidersConfigMap();
  if (!map[providerId]) return true;
  return map[providerId].enabled !== false;
}

export async function setProviderEnabled(providerId, enabled) {
  const saved = (await storeGet(KEY_PROVIDERS_CONFIG, {})) || {};
  if (!DEFAULT_PROVIDERS_STATE[providerId]) {
    throw new Error(`Fournisseur inconnu: ${providerId}`);
  }
  saved[providerId] = {
    ...(saved[providerId] || {}),
    enabled: Boolean(enabled),
    updatedAt: Date.now()
  };
  await storeSet(KEY_PROVIDERS_CONFIG, saved);
  memProvidersCache = { ts: 0, map: null };
  return await getProvidersConfigMap();
}

export async function getUnifiedProvidersOverview() {
  const [builtinMap, iptvRaw] = await Promise.all([
    getProvidersConfigMap(),
    listIptvSourcesRaw()
  ]);
  const builtins = Object.values(builtinMap);
  const customIptv = iptvRaw.map((src, idx) => {
    const clean = sanitizeIptvSourceForAdmin(src);
    return {
      ...clean,
      slotLabel: `M3U ${idx + 1}`,
      kind: "custom_iptv"
    };
  });
  return { builtins, customIptv };
}

export async function getCategoriesConfig() {
  if (memCategoriesCache.cfg && Date.now() - memCategoriesCache.ts < 15_000) {
    return memCategoriesCache.cfg;
  }
  const raw = (await storeGet(KEY_CATEGORIES_CONFIG, null)) || {};
  const cfg = {
    disabled: raw.disabled && typeof raw.disabled === "object" ? raw.disabled : {},
    renamed: raw.renamed && typeof raw.renamed === "object" ? raw.renamed : {},
    pinned: Array.isArray(raw.pinned) ? raw.pinned : []
  };
  memCategoriesCache = { ts: Date.now(), cfg };
  return cfg;
}

export async function updateCategoryConfig({ categoryKey, enabled, newLabel }) {
  const cfg = await getCategoriesConfig();
  const key = String(categoryKey || "").trim();
  if (!key) throw new Error("Clé catégorie requise.");

  if (typeof enabled === "boolean") {
    if (enabled) delete cfg.disabled[key];
    else cfg.disabled[key] = true;
  }
  if (typeof newLabel === "string") {
    const trimmed = newLabel.trim().slice(0, 80);
    if (trimmed) cfg.renamed[key] = trimmed;
    else delete cfg.renamed[key];
  }
  await storeSet(KEY_CATEGORIES_CONFIG, cfg);
  memCategoriesCache = { ts: 0, cfg: null };
  return cfg;
}

export function applyCategoryRulesToItems(items, catCfg) {
  if (!Array.isArray(items) || !catCfg) return items || [];
  const dis = catCfg.disabled || {};
  const ren = catCfg.renamed || {};
  const out = [];
  for (const it of items) {
    if (!it) continue;
    const rawCat = String(it.category || it.group || "Live TV").trim();
    if (dis[rawCat]) continue;
    if (ren[rawCat]) {
      out.push({ ...it, category: ren[rawCat], group: ren[rawCat], _origCategory: rawCat });
    } else {
      out.push(it);
    }
  }
  return out;
}

/**
 * Agrège le catalogue complet de toutes les chaînes et catégories pour la page Admin (avec filtres & pagination).
 */
export async function queryAdminChannelsAndCategories({
  contentType = "live",
  providerFilter = "all",
  categoryFilter = "all",
  statusFilter = "all",
  searchQuery = "",
  page = 1,
  perPage = 25
} = {}) {
  const [iptvSources, disabledRaw, healthRaw, catCfg, providersMap, lineupCfg, overridesMap, quarantineState] = await Promise.all([
    listIptvSourcesRaw(),
    storeGet(KEY_DISABLED_CHANNELS, {}),
    storeGet(KEY_CHANNEL_HEALTH, { channels: [] }),
    getCategoriesConfig(),
    getProvidersConfigMap(),
    getLineupConfig(),
    getChannelOverrides(),
    getStreamQuarantineState()
  ]);

  const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
  const healthMap = new Map();
  for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (h?.id) healthMap.set(h.id, h);
  }
  const lineupMap = new Map();
  for (const le of lineupCfg.entries || []) {
    if (le?.id) lineupMap.set(le.id, le);
  }
  const qMap = quarantineState.items || {};
  const nowMs = Date.now();

  const cType = ["all", "live", "vod", "series", "adult"].includes(contentType) ? contentType : "live";
  const includeLive = cType === "all" || cType === "live" || cType === "adult";
  const includeVod = cType === "all" || cType === "vod" || cType === "adult";
  const includeSeries = cType === "all" || cType === "series" || cType === "adult";

  const q = String(searchQuery || "").trim().toLowerCase();
  const safePerPage = Math.max(10, Math.min(100, Number(perPage) || 25));
  const reqPage = Math.max(1, Number(page) || 1);

  const categoriesSummary = new Map();
  const filtered = [];
  let totalAll = 0;

  const ensureCatEntry = (catName, kind, isAdult, providerLabel, providerId) => {
    const mapKey = `${kind || "live"}:${isAdult ? "1" : "0"}:${catName}`;
    let entry = categoriesSummary.get(mapKey);
    if (!entry) {
      entry = {
        key: catName,
        displayLabel: catCfg.renamed?.[catName] || catName,
        kind: kind || "live",
        isAdult: Boolean(isAdult),
        enabled: !catCfg.disabled?.[catName],
        total: 0,
        online: 0,
        dead: 0,
        providers: new Set(),
        providerIds: new Set()
      };
      categoriesSummary.set(mapKey, entry);
    }
    if (providerLabel) entry.providers.add(providerLabel);
    if (providerId) entry.providerIds.add(providerId);
    return entry;
  };

  const considerItem = (ch) => {
    if (cType === "adult" && !ch.isAdult) return;
    if (cType !== "adult" && ch.isAdult && providerFilter !== "adult" && categoryFilter === "all") return;
    if (cType !== "all" && cType !== "adult" && (ch.mediaKind || "live") !== cType) return;

    const h = healthMap.get(ch.id);
    const isDeleted = Boolean(disabledMap[ch.id]);
    const qInfo = qMap[ch.id];
    const isQuarantined = Boolean(qInfo && Number(qInfo.cooldownUntil || 0) > nowMs);
    const healthStatus = isDeleted ? "disabled" : (isQuarantined ? "quarantined" : (h?.status || "untested"));
    const catName = String(ch.group || ch.category || "Live TV").trim();
    const lineupEntry = lineupMap.get(ch.id);
    const ov = overridesMap[ch.id];

    const matchesProv =
      !providerFilter ||
      providerFilter === "all" ||
      (providerFilter === "adult" ? (ch.isAdult || ch.providerId === "adult") : ch.providerId === providerFilter);
    if (!matchesProv) return;

    const prevCat = ensureCatEntry(catName, ch.mediaKind || "live", ch.isAdult, ch.providerLabel, ch.providerId);
    prevCat.total += 1;
    if (healthStatus === "online") prevCat.online += 1;
    if (healthStatus === "dead" || healthStatus === "quarantined") prevCat.dead += 1;

    totalAll += 1;
    if (categoryFilter && categoryFilter !== "all" && catName !== categoryFilter) return;
    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "dead" && healthStatus !== "dead") return;
      if (statusFilter === "online" && healthStatus !== "online") return;
      if (statusFilter === "disabled" && healthStatus !== "disabled") return;
      if (statusFilter === "quarantined" && healthStatus !== "quarantined") return;
      if (statusFilter === "untested" && healthStatus !== "untested") return;
    }
    if (q) {
      const dispCat = catCfg.renamed?.[catName] || catName;
      if (
        !ch.name.toLowerCase().includes(q) &&
        !catName.toLowerCase().includes(q) &&
        !dispCat.toLowerCase().includes(q) &&
        !ch.id.toLowerCase().includes(q)
      ) {
        return;
      }
    }

    filtered.push({
      id: ch.id,
      name: (ov && ov.customName) || ch.name,
      logo: (ov && ov.customLogo) || ch.logo || "",
      mediaKind: ch.mediaKind || "live",
      isAdult: Boolean(ch.isAdult),
      category: catName,
      displayCategory: catCfg.renamed?.[catName] || catName,
      categoryEnabled: !catCfg.disabled?.[catName],
      providerId: ch.providerId,
      providerLabel: ch.providerLabel,
      providerEnabled: ch.providerEnabled,
      url: (ov && ov.overrideUrl) || ch.url || "",
      overrideUrl: (ov && ov.overrideUrl) || "",
      hasOverride: Boolean(ov && ov.overrideUrl),
      channelNumber: lineupEntry ? lineupEntry.number : null,
      pinned: Boolean(lineupEntry?.pinned),
      inLineup: Boolean(lineupEntry),
      quarantined: isQuarantined,
      cooldownUntil: qInfo?.cooldownUntil || 0,
      status: healthStatus,
      kept: Boolean(h?.kept),
      reason: isDeleted
        ? "Masquée par admin"
        : (isQuarantined
          ? `Au repos (${qInfo.lastError || "échecs répétés"})`
          : (h?.reason || (ch.mediaKind === "live" ? "Non testée" : `VOD ${(ch.ext || "HD").toUpperCase()}`))),
      latencyMs: h?.latencyMs || 0
    });
  };

  // 1. Custom IPTV Sources (M3U 1, M3U 2, ...) — register full 577-category tree + hydrate selected category on demand
  for (let idx = 0; idx < iptvSources.length; idx++) {
    const src = iptvSources[idx];
    const label = `M3U ${idx + 1} · ${src.name}`;
    const pId = `iptv:${src.id}`;
    const pOn = src.enabled !== false;
    const allowSrcCats = !providerFilter || providerFilter === "all" || providerFilter === pId || providerFilter === "adult";

    const catsTree = allowSrcCats ? await getIptvCategoriesTree(src) : { live: [], vod: [], series: [] };
    if (includeLive) {
      for (const c of catsTree.live || []) {
        if (cType === "adult" && !c.isAdult) continue;
        if (cType !== "adult" && c.isAdult && providerFilter !== "adult") continue;
        ensureCatEntry(c.category_name, "live", c.isAdult, label, pId);
      }
    }
    if (includeVod) {
      for (const c of catsTree.vod || []) {
        if (cType === "adult" && !c.isAdult) continue;
        if (cType !== "adult" && c.isAdult && providerFilter !== "adult") continue;
        ensureCatEntry(c.category_name, "vod", c.isAdult, label, pId);
      }
    }
    if (includeSeries) {
      for (const c of catsTree.series || []) {
        if (cType === "adult" && !c.isAdult) continue;
        if (cType !== "adult" && c.isAdult && providerFilter !== "adult") continue;
        ensureCatEntry(c.category_name, "series", c.isAdult, label, pId);
      }
    }

    if (categoryFilter && categoryFilter !== "all") {
      if (includeLive) await ensureXtreamCategoryHydrated(src, "live", categoryFilter).catch(() => {});
      if (includeVod) await ensureXtreamCategoryHydrated(src, "vod", categoryFilter).catch(() => {});
      if (includeSeries) await ensureXtreamCategoryHydrated(src, "series", categoryFilter).catch(() => {});
    }

    if (includeLive) {
      const chs = await getChannelsForIptvSource(src, { autoSyncIfEmpty: false });
      for (const c of chs) {
        const adult = Boolean(c.isAdult) || isAdultIptvContent(c.name, c.group);
        const tokPref = adult ? "iptv-adult-src" : "iptv-src";
        considerItem({
          id: `iptv:${src.id}:${c.key}`,
          name: c.name,
          mediaKind: "live",
          isAdult: adult,
          group: c.group || "IPTV Direct",
          providerId: pId,
          providerLabel: label,
          providerEnabled: pOn,
          url: `https://kibangoutv.online/live/play/${tokPref}:${src.id}:${c.key}`
        });
      }
    }

    if (includeVod) {
      const vods = await getVodForIptvSource(src, { autoSyncIfEmpty: false });
      for (const v of vods) {
        const adult = Boolean(v.a) || isAdultIptvContent(v.n, v.g);
        const pref = adult ? "iptv-avod" : "iptv-vod";
        considerItem({
          id: `${pref}:${src.id}:${v.id}:${v.e || "mp4"}`,
          name: v.n,
          mediaKind: "vod",
          ext: v.e || "mp4",
          isAdult: adult,
          group: v.g || "Films VOD",
          providerId: pId,
          providerLabel: label,
          providerEnabled: pOn,
          url: ""
        });
      }
    }

    if (includeSeries) {
      const sers = await getSeriesForIptvSource(src, { autoSyncIfEmpty: false });
      for (const s of sers) {
        const adult = Boolean(s.a) || isAdultIptvContent(s.n, s.g);
        const pref = adult ? "iptv-aser" : "iptv-ser";
        considerItem({
          id: `${pref}:${src.id}:${s.id}`,
          name: s.n,
          mediaKind: "series",
          ext: "serie",
          isAdult: adult,
          group: s.g || "Séries",
          providerId: pId,
          providerLabel: label,
          providerEnabled: pOn,
          url: ""
        });
      }
    }
  }

  // 2. Local Bouquets (Canal+ Congo, beIN, Locales)
  if (includeLive && cType !== "adult") {
    const localFiles = [
      { rel: "kibangou-addon/catalog/live/canal_congo.json", label: "Canal+ Congo" },
      { rel: "kibangou-addon/catalog/live/local_channels.json", label: "Chaînes Locales" },
      { rel: "kibangou-addon/catalog/live/bein.json", label: "beIN & DAZN" }
    ];
    for (const lf of localFiles) {
      try {
        const p = path.join(process.cwd(), lf.rel);
        if (!fs.existsSync(p)) continue;
        const d = JSON.parse(fs.readFileSync(p, "utf8"));
        for (const it of Array.isArray(d?.items) ? d.items : []) {
          if (!it?.id || !it?.name) continue;
          considerItem({
            id: String(it.id),
            name: it.name,
            mediaKind: "live",
            isAdult: false,
            group: it.category || it.group || lf.label,
            providerId: "local",
            providerLabel: `Local · ${lf.label}`,
            providerEnabled: providersMap.local_bouquets?.enabled !== false,
            url: it.url || ""
          });
        }
      } catch {}
    }
  }

  // 3. Built-in Vuma Live, EasyPlay Live & Previously scanned Adult channels
  if (includeLive) {
    const seenIds = new Set(filtered.map((c) => c.id));
    const wantVuma = !providerFilter || providerFilter === "all" || providerFilter === "vuma";
    const wantEasy = !providerFilter || providerFilter === "all" || providerFilter === "easyplay";
    const withRace = (p, ms, fb) => Promise.race([p.catch(() => fb), new Promise((r) => setTimeout(() => r(fb), ms))]);
    const [vumaLiveArr, easyLiveArr] = await Promise.all([
      wantVuma ? withRace(fetchVumaLiveCatalog(""), 2000, []) : Promise.resolve([]),
      wantEasy ? withRace(fetchEasyplayLiveCatalog("live"), 2000, []) : Promise.resolve([])
    ]);

    for (const v of Array.isArray(vumaLiveArr) ? vumaLiveArr : []) {
      if (!v?.id || seenIds.has(v.id)) continue;
      seenIds.add(v.id);
      considerItem({
        id: v.id,
        name: v.name,
        logo: v.logo || v.images?.logo || "",
        mediaKind: "live",
        isAdult: false,
        group: v.group || v.country || "Vuma Live",
        providerId: "vuma",
        providerLabel: "Vuma Live",
        providerEnabled: providersMap.vuma_vavoo?.enabled !== false,
        url: v.url || ""
      });
    }

    for (const e of Array.isArray(easyLiveArr) ? easyLiveArr : []) {
      if (!e?.id || seenIds.has(e.id)) continue;
      seenIds.add(e.id);
      const isAdult = isAdultIptvContent(e.name, e.group || e.category);
      considerItem({
        id: e.id,
        name: e.name,
        logo: e.logo || e.images?.logo || "",
        mediaKind: "live",
        isAdult,
        group: e.group || e.category || (isAdult ? "Adulte +18" : "EasyPlay Live"),
        providerId: isAdult ? "adult" : "easyplay",
        providerLabel: isAdult ? "Addon Adulte +18" : "EasyPlay Live",
        providerEnabled: isAdult ? providersMap.adult_addon?.enabled !== false : providersMap.easyplay?.enabled !== false,
        url: e.url || ""
      });
    }

    for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
      if (!h?.id || seenIds.has(h.id) || String(h.id).startsWith("iptv")) continue;
      seenIds.add(h.id);
      const isAdult = h.source === "adult" || isAdultIptvContent(h.name, h.group);
      considerItem({
        id: h.id,
        name: h.name || h.id,
        mediaKind: "live",
        isAdult,
        group: h.group || (isAdult ? "Adulte +18" : "EasyPlay Live"),
        providerId: isAdult ? "adult" : "easyplay",
        providerLabel: isAdult ? "Addon Adulte +18" : "EasyPlay Live",
        providerEnabled: isAdult ? providersMap.adult_addon?.enabled !== false : providersMap.easyplay?.enabled !== false,
        url: h.url || ""
      });
    }
  }

  await assignDeterministicChannelNumbers(filtered, { lineupCfg, persistNew: true });
  if (!categoryFilter || categoryFilter === "all") {
    filtered.sort((a, b) => (Number(a.channelNumber) || 999999) - (Number(b.channelNumber) || 999999));
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / safePerPage));
  const safePage = Math.max(1, Math.min(totalPages, reqPage));
  const startIdx = (safePage - 1) * safePerPage;

  const categories = [...categoriesSummary.values()]
    .map((cat) => ({
      ...cat,
      providers: [...cat.providers],
      providerIds: [...cat.providerIds]
    }))
    .sort((a, b) => (b.total - a.total) || a.displayLabel.localeCompare(b.displayLabel, "fr"));

  return {
    contentType: cType,
    totalAll,
    totalFiltered: filtered.length,
    page: safePage,
    perPage: safePerPage,
    totalPages,
    channels: filtered.slice(startIdx, startIdx + safePerPage),
    categories
  };
}

export function normalizeDuplicateChannelName(rawName) {
  let s = String(rawName || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[a-z]{2,4}\s*[:|/-]\s*/i, "")
    .replace(/^\[[^\]]{1,12}\]\s*/g, "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\b(4k|uhd|8k|fhd|hd|sd|hq|hevc|h\.?265|h\.?264|raw|50fps|60fps|vip|backup|bk\d*|alt\d*|live|tv\s*direct|multi|fr|uk|us|es|pt|be|ch|af)\b/gi, " ")
    .replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) s = String(rawName || "").toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
  return s;
}

function scoreChannelCopyQuality(ch, healthStatus) {
  const n = String(ch.name || "").toLowerCase();
  let score = 0;
  if (healthStatus === "online") score += 200;
  else if (healthStatus === "untested") score += 20;
  else if (healthStatus === "dead") score -= 300;
  else if (healthStatus === "disabled") score -= 400;

  if (/(\b4k\b|\buhd\b|2160)/i.test(n)) score += 35;
  else if (/(\bfhd\b|1080)/i.test(n)) score += 25;
  else if (/\bhd\b|720/i.test(n)) score += 15;
  if (/(backup|\bbk\d*\b|\balt\b|\bsd\b|low)/i.test(n)) score -= 12;
  if (ch.latencyMs > 0) score -= Math.min(30, Math.round(ch.latencyMs / 200));
  return score;
}

export async function queryAdminDuplicateChannels({
  providerFilter = "all",
  mode = "all",
  searchQuery = "",
  page = 1,
  perPage = 20
} = {}) {
  const [iptvSources, disabledRaw, healthRaw, providersMap] = await Promise.all([
    listIptvSourcesRaw(),
    storeGet(KEY_DISABLED_CHANNELS, {}),
    storeGet(KEY_CHANNEL_HEALTH, { channels: [] }),
    getProvidersConfigMap()
  ]);

  const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
  const healthMap = new Map();
  for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (h?.id) healthMap.set(h.id, h);
  }

  const allPool = [];
  const pushChan = (ch) => {
    if (!ch || !ch.id || !ch.name) return;
    if (providerFilter && providerFilter !== "all") {
      if (providerFilter === "adult") {
        if (!ch.isAdult && ch.providerId !== "adult") return;
      } else if (providerFilter === "custom_iptv") {
        if (!String(ch.providerId || "").startsWith("iptv:")) return;
      } else if (ch.providerId !== providerFilter) {
        return;
      }
    }
    const h = healthMap.get(ch.id);
    const isDisabled = Boolean(disabledMap[ch.id]);
    const status = isDisabled ? "disabled" : (h?.status || "untested");
    allPool.push({
      id: ch.id,
      name: ch.name,
      group: ch.group || "Live TV",
      providerId: ch.providerId,
      providerLabel: ch.providerLabel,
      isAdult: Boolean(ch.isAdult),
      url: ch.url || "",
      status,
      reason: isDisabled ? "Masquée par admin" : (h?.reason || "Non testée"),
      latencyMs: Number(h?.latencyMs || 0),
      qualityScore: scoreChannelCopyQuality({ ...ch, latencyMs: Number(h?.latencyMs || 0) }, status)
    });
  };

  for (let idx = 0; idx < iptvSources.length; idx++) {
    const src = iptvSources[idx];
    const chs = await getChannelsForIptvSource(src, { autoSyncIfEmpty: false });
    const label = `M3U ${idx + 1} · ${src.name}`;
    for (const c of chs) {
      const adult = Boolean(c.isAdult) || isAdultIptvContent(c.name, c.group);
      const tokPref = adult ? "iptv-adult-src" : "iptv-src";
      pushChan({
        id: `iptv:${src.id}:${c.key}`,
        name: c.name,
        group: c.group || "IPTV Direct",
        isAdult: adult,
        providerId: `iptv:${src.id}`,
        providerLabel: label,
        url: `https://kibangoutv.online/live/play/${tokPref}:${src.id}:${c.key}`
      });
    }
  }

  for (const lf of [
    { rel: "kibangou-addon/catalog/live/canal_congo.json", label: "Canal+ Congo" },
    { rel: "kibangou-addon/catalog/live/local_channels.json", label: "Chaînes Locales" },
    { rel: "kibangou-addon/catalog/live/bein.json", label: "beIN & DAZN" }
  ]) {
    try {
      const p = path.join(process.cwd(), lf.rel);
      if (!fs.existsSync(p)) continue;
      const d = JSON.parse(fs.readFileSync(p, "utf8"));
      for (const it of Array.isArray(d?.items) ? d.items : []) {
        if (!it?.id || !it?.name) continue;
        pushChan({
          id: String(it.id),
          name: it.name,
          group: it.category || it.group || lf.label,
          providerId: "local",
          providerLabel: `Local · ${lf.label}`,
          url: it.url || ""
        });
      }
    } catch {}
  }

  const seenIds = new Set(allPool.map((c) => c.id));
  for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (!h?.id || seenIds.has(h.id) || String(h.id).startsWith("iptv")) continue;
    seenIds.add(h.id);
    const isAdult = h.source === "adult" || isAdultIptvContent(h.name, h.group);
    pushChan({
      id: h.id,
      name: h.name || h.id,
      group: h.group || (isAdult ? "Adulte +18" : "EasyPlay Live"),
      isAdult,
      providerId: isAdult ? "adult" : "easyplay",
      providerLabel: isAdult ? "Addon Adulte +18" : "EasyPlay Live",
      url: h.url || ""
    });
  }

  const groupsMap = new Map();
  for (const ch of allPool) {
    const canon = normalizeDuplicateChannelName(ch.name);
    if (!canon || canon.length < 2) continue;
    const gKey = ch.isAdult ? `adult:${canon}` : canon;
    let grp = groupsMap.get(gKey);
    if (!grp) {
      grp = { key: gKey, canonicalName: canon.toUpperCase(), items: [] };
      groupsMap.set(gKey, grp);
    }
    grp.items.push(ch);
  }

  const q = String(searchQuery || "").trim().toLowerCase();
  const duplicateGroups = [];
  let totalDeadInDuplicates = 0;

  for (const grp of groupsMap.values()) {
    const activeItems = grp.items.filter((x) => x.status !== "disabled");
    if (activeItems.length < 2 && !(mode === "with_disabled" && grp.items.length >= 2)) continue;

    grp.items.sort((a, b) => b.qualityScore - a.qualityScore);
    const deadCount = grp.items.filter((x) => x.status === "dead").length;
    const onlineCount = grp.items.filter((x) => x.status === "online").length;
    const untestedCount = grp.items.filter((x) => x.status === "untested").length;
    totalDeadInDuplicates += deadCount;

    if (mode === "dead_dups" && deadCount === 0) continue;
    if (q && !grp.canonicalName.toLowerCase().includes(q) && !grp.items.some((i) => `${i.name} ${i.group}`.toLowerCase().includes(q))) {
      continue;
    }

    const bestCandidate = grp.items.find((x) => x.status !== "dead" && x.status !== "disabled") || grp.items[0];
    duplicateGroups.push({
      key: grp.key,
      canonicalName: grp.canonicalName,
      count: grp.items.length,
      onlineCount,
      deadCount,
      untestedCount,
      recommendedKeepId: bestCandidate?.id || "",
      items: grp.items
    });
  }

  duplicateGroups.sort((a, b) => (b.deadCount - a.deadCount) || (b.count - a.count) || a.canonicalName.localeCompare(b.canonicalName, "fr"));

  const safePerPage = Math.max(5, Math.min(50, Number(perPage) || 20));
  const totalPages = Math.max(1, Math.ceil(duplicateGroups.length / safePerPage));
  const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1));
  const start = (safePage - 1) * safePerPage;

  return {
    totalChannelsChecked: allPool.length,
    totalDuplicateGroups: duplicateGroups.length,
    totalDuplicateCopies: duplicateGroups.reduce((acc, g) => acc + g.count, 0),
    totalDeadInDuplicates,
    page: safePage,
    perPage: safePerPage,
    totalPages,
    groups: duplicateGroups.slice(start, start + safePerPage)
  };
}

export async function getStreamingSettings() {
  const raw = (await storeGet(KEY_STREAMING_SETTINGS, {})) || {};
  return {
    autoRefreshMinutes: Math.max(5, Math.min(1440, Number(raw.autoRefreshMinutes) || 45)),
    validateOnSync: raw.validateOnSync !== false,
    quarantineThreshold: Math.max(1, Math.min(10, Number(raw.quarantineThreshold) || 2)),
    quarantineMinutes: Math.max(1, Math.min(1440, Number(raw.quarantineMinutes) || 30)),
    probeTimeoutMs: Math.max(1500, Math.min(15000, Number(raw.probeTimeoutMs) || 4500)),
    maxConcurrentStreams: Math.max(1, Math.min(50, Number(raw.maxConcurrentStreams) || 4)),
    extraBufferSec: Math.max(0, Math.min(60, Number(raw.extraBufferSec) || 15)),
    showPlayerStats: raw.showPlayerStats !== false,
    updatedAt: raw.updatedAt || 0
  };
}

export async function saveStreamingSettings(patch = {}) {
  const cur = await getStreamingSettings();
  const next = {
    autoRefreshMinutes: Math.max(5, Math.min(1440, Number(patch.autoRefreshMinutes ?? cur.autoRefreshMinutes) || 45)),
    validateOnSync: typeof patch.validateOnSync === "boolean" ? patch.validateOnSync : cur.validateOnSync,
    quarantineThreshold: Math.max(1, Math.min(10, Number(patch.quarantineThreshold ?? cur.quarantineThreshold) || 2)),
    quarantineMinutes: Math.max(1, Math.min(1440, Number(patch.quarantineMinutes ?? cur.quarantineMinutes) || 30)),
    probeTimeoutMs: Math.max(1500, Math.min(15000, Number(patch.probeTimeoutMs ?? cur.probeTimeoutMs) || 4500)),
    maxConcurrentStreams: Math.max(1, Math.min(50, Number(patch.maxConcurrentStreams ?? cur.maxConcurrentStreams) || 4)),
    extraBufferSec: Math.max(0, Math.min(60, Number(patch.extraBufferSec ?? cur.extraBufferSec) || 15)),
    showPlayerStats: typeof patch.showPlayerStats === "boolean" ? patch.showPlayerStats : cur.showPlayerStats,
    updatedAt: Date.now()
  };
  await storeSet(KEY_STREAMING_SETTINGS, next);
  return next;
}

export async function getLineupConfig() {
  const raw = (await storeGet(KEY_CHANNEL_LINEUP, {})) || {};
  return {
    includeNumbers: raw.includeNumbers !== false,
    groupMode: ["category", "provider", "none"].includes(raw.groupMode) ? raw.groupMode : "category",
    sportsFirst: raw.sportsFirst !== false,
    numberOffset: Math.max(1, Math.min(9000, Number(raw.numberOffset) || 1)),
    entries: Array.isArray(raw.entries) ? raw.entries : [],
    updatedAt: raw.updatedAt || 0
  };
}

const fixedChReg = {
  loaded: false,
  loading: null,
  map: {},
  used: new Set(),
  nextNumber: 1,
  dirty: false,
  flushTimer: null
};

function scheduleFixedRegistryFlush() {
  fixedChReg.dirty = true;
  if (fixedChReg.flushTimer) return;
  fixedChReg.flushTimer = setTimeout(async () => {
    fixedChReg.flushTimer = null;
    if (!fixedChReg.dirty) return;
    fixedChReg.dirty = false;
    try {
      await storeSet(KEY_CHANNEL_NUMBERS, {
        map: fixedChReg.map,
        nextNumber: fixedChReg.nextNumber,
        updatedAt: Date.now()
      });
    } catch {}
  }, 1500);
}

function allocateNextFreeChannelNum() {
  while (fixedChReg.used.has(fixedChReg.nextNumber)) {
    fixedChReg.nextNumber++;
  }
  const n = fixedChReg.nextNumber;
  fixedChReg.used.add(n);
  fixedChReg.nextNumber++;
  return n;
}

async function hydrateFixedChannelRegistry(lineupEntries = []) {
  if (!fixedChReg.loaded) {
    if (!fixedChReg.loading) {
      fixedChReg.loading = (async () => {
        try {
          const saved = await storeGet(KEY_CHANNEL_NUMBERS, null);
          if (saved && saved.map && typeof saved.map === "object") {
            fixedChReg.map = { ...saved.map };
            for (const val of Object.values(fixedChReg.map)) {
              const n = Number(val);
              if (n > 0) {
                fixedChReg.used.add(n);
                if (n >= fixedChReg.nextNumber) fixedChReg.nextNumber = n + 1;
              }
            }
          }
          // Seed core local bouquets deterministically once so baseline numbers never drift
          for (const rel of ["canal_congo.json", "bein.json", "local_channels.json"]) {
            try {
              const p = path.join(process.cwd(), "kibangou-addon", "catalog", "live", rel);
              if (!fs.existsSync(p)) continue;
              const d = JSON.parse(fs.readFileSync(p, "utf8"));
              for (const ch of Array.isArray(d?.items) ? d.items : []) {
                const cid = String(ch?.id || "").trim();
                if (!cid || fixedChReg.map[cid]) continue;
                fixedChReg.map[cid] = allocateNextFreeChannelNum();
                fixedChReg.dirty = true;
              }
            } catch {}
          }
          if (fixedChReg.dirty) scheduleFixedRegistryFlush();
        } catch {}
        fixedChReg.loaded = true;
        fixedChReg.loading = null;
      })();
    }
    await fixedChReg.loading;
  }

  for (const le of Array.isArray(lineupEntries) ? lineupEntries : []) {
    const id = String(le?.id || "").trim();
    const num = Math.max(1, Number(le?.number) || 0);
    if (!id || !num) continue;
    if (fixedChReg.map[id] !== num) {
      fixedChReg.map[id] = num;
      fixedChReg.used.add(num);
      if (num >= fixedChReg.nextNumber) fixedChReg.nextNumber = num + 1;
      fixedChReg.dirty = true;
    }
  }
  if (fixedChReg.dirty) scheduleFixedRegistryFlush();
}

/**
 * Attribue à chaque chaîne Live un numéro fixe persistant partagé entre l'Admin et le Client.
 */
export async function assignDeterministicChannelNumbers(channels = [], { lineupCfg = null, persistNew = true } = {}) {
  const list = Array.isArray(channels) ? channels : [];
  if (list.length === 0) return list;

  const cfg = lineupCfg || (await getLineupConfig().catch(() => ({ entries: [] })));
  await hydrateFixedChannelRegistry(cfg?.entries || []);

  const missing = [];
  for (const ch of list) {
    if (!ch || !ch.id) continue;
    if (!fixedChReg.map[ch.id] && persistNew) {
      missing.push(ch);
    }
  }

  if (missing.length > 0) {
    missing.sort((a, b) => {
      const ka = `${a.group || a.category || ""}|${a.name || ""}|${a.id}`;
      const kb = `${b.group || b.category || ""}|${b.name || ""}|${b.id}`;
      return ka.localeCompare(kb, "fr");
    });
    for (const ch of missing) {
      if (!fixedChReg.map[ch.id]) {
        fixedChReg.map[ch.id] = allocateNextFreeChannelNum();
      }
    }
    scheduleFixedRegistryFlush();
  }

  for (const ch of list) {
    if (!ch || !ch.id) continue;
    const n = Number(fixedChReg.map[ch.id] || 0);
    if (n > 0) {
      ch.channelNumber = n;
      ch.number = n;
    }
  }
  return list;
}

export async function saveLineupConfig(patch = {}) {
  const cur = await getLineupConfig();
  const rawEntries = Array.isArray(patch.entries) ? patch.entries : cur.entries;
  const cleanEntries = [];
  const seen = new Set();
  for (let i = 0; i < rawEntries.length && cleanEntries.length < 2000; i++) {
    const it = rawEntries[i];
    const id = String(it?.id || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    cleanEntries.push({
      id,
      name: String(it?.name || id).slice(0, 100),
      category: String(it?.category || "Live TV").slice(0, 80),
      providerLabel: String(it?.providerLabel || "").slice(0, 80),
      number: Math.max(1, Number(it?.number) || (i + 1)),
      pinned: Boolean(it?.pinned)
    });
  }
  const next = {
    includeNumbers: typeof patch.includeNumbers === "boolean" ? patch.includeNumbers : cur.includeNumbers,
    groupMode: ["category", "provider", "none"].includes(patch.groupMode) ? patch.groupMode : cur.groupMode,
    sportsFirst: typeof patch.sportsFirst === "boolean" ? patch.sportsFirst : cur.sportsFirst,
    numberOffset: Math.max(1, Math.min(9000, Number(patch.numberOffset ?? cur.numberOffset) || 1)),
    entries: cleanEntries,
    updatedAt: Date.now()
  };
  await storeSet(KEY_CHANNEL_LINEUP, next);
  await hydrateFixedChannelRegistry(cleanEntries);
  return next;
}

export async function getChannelOverrides() {
  const raw = (await storeGet(KEY_CHANNEL_OVERRIDES, {})) || {};
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

export async function saveChannelOverride({ id = "", overrideUrl = "", customName = "", customLogo = "" } = {}) {
  const chId = String(id || "").trim();
  if (!chId) throw new Error("Identifiant chaîne requis.");
  const map = { ...(await getChannelOverrides()) };
  const cleanUrl = String(overrideUrl || "").trim();
  const cleanName = String(customName || "").trim().slice(0, 100);
  const cleanLogo = String(customLogo || "").trim().slice(0, 300);

  if (!cleanUrl && !cleanName && !cleanLogo) {
    delete map[chId];
  } else {
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
      throw new Error("L'URL de substitution doit commencer par http:// ou https://");
    }
    map[chId] = {
      id: chId,
      overrideUrl: cleanUrl,
      customName: cleanName,
      customLogo: cleanLogo,
      updatedAt: Date.now()
    };
  }
  await storeSet(KEY_CHANNEL_OVERRIDES, map);
  return map;
}

export async function getStreamQuarantineState() {
  const raw = (await storeGet(KEY_STREAM_QUARANTINE, {})) || {};
  const items = raw.items && typeof raw.items === "object" ? { ...raw.items } : {};
  const now = Date.now();
  const activeList = Object.values(items).filter((x) => x && Number(x.cooldownUntil || 0) > now);
  return {
    items,
    activeList,
    stats: {
      failoverSwitches: Number(raw.stats?.failoverSwitches || 0),
      frozenCount: Number(raw.stats?.frozenCount || 0),
      connectErrorCount: Number(raw.stats?.connectErrorCount || 0),
      totalTests: Number(raw.stats?.totalTests || 0),
      lastRefreshAt: Number(raw.stats?.lastRefreshAt || 0),
      lastRefreshDurationMs: Number(raw.stats?.lastRefreshDurationMs || 0)
    }
  };
}

export async function recordStreamProbeOutcome(ch, isOk, reason = "") {
  return await recordBatchProbeOutcomes([
    {
      id: ch?.id,
      name: ch?.name,
      source: ch?.providerLabel || ch?.source || "",
      status: isOk ? "online" : "dead",
      reason
    }
  ]);
}

export async function recordBatchProbeOutcomes(results = []) {
  const [state, cfg] = await Promise.all([
    getStreamQuarantineState(),
    getStreamingSettings()
  ]);
  const items = { ...state.items };
  const stats = { ...state.stats };
  const now = Date.now();

  for (const r of Array.isArray(results) ? results : []) {
    const chId = String(r?.id || "").trim();
    if (!chId) continue;
    stats.totalTests += 1;
    const isOk = r?.status === "online";
    const reason = String(r?.reason || "Flux hors ligne");
    const prev = items[chId] || { id: chId, name: r?.name || chId, providerLabel: r?.source || "", failCount: 0 };
    if (isOk) {
      delete items[chId];
    } else {
      const nextFails = (Number(prev.failCount) || 0) + 1;
      if (/timeout|abort|figé|stall/i.test(reason)) stats.frozenCount += 1;
      else stats.connectErrorCount += 1;
      if (nextFails >= cfg.quarantineThreshold) {
        stats.failoverSwitches += 1;
      }
      items[chId] = {
        ...prev,
        failCount: nextFails,
        lastError: reason.slice(0, 120),
        lastFailedAt: now,
        cooldownUntil: nextFails >= cfg.quarantineThreshold ? (now + cfg.quarantineMinutes * 60_000) : 0
      };
    }
  }
  await storeSet(KEY_STREAM_QUARANTINE, { items, stats });
  return { items, stats };
}

export async function wakeQuarantinedStream(id = "all") {
  const state = await getStreamQuarantineState();
  const items = { ...state.items };
  if (id === "all") {
    for (const k of Object.keys(items)) delete items[k];
  } else if (items[id]) {
    delete items[id];
  }
  await storeSet(KEY_STREAM_QUARANTINE, { items, stats: state.stats });
  return await getStreamQuarantineState();
}

export async function clearQuarantineAndStats() {
  const fresh = {
    items: {},
    stats: { failoverSwitches: 0, frozenCount: 0, connectErrorCount: 0, totalTests: 0, lastRefreshAt: 0, lastRefreshDurationMs: 0 }
  };
  await storeSet(KEY_STREAM_QUARANTINE, fresh);
  return fresh;
}

export async function recordDataRefreshTiming(durationMs) {
  const state = await getStreamQuarantineState();
  state.stats.lastRefreshAt = Date.now();
  state.stats.lastRefreshDurationMs = Math.max(0, Number(durationMs) || 0);
  await storeSet(KEY_STREAM_QUARANTINE, { items: state.items, stats: state.stats });
  return state.stats;
}
