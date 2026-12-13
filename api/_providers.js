import fs from "node:fs";
import path from "node:path";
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

export const KEY_PROVIDERS_CONFIG = "kibangou_providers_config";
export const KEY_CATEGORIES_CONFIG = "kibangou_categories_config";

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
  const [iptvSources, disabledRaw, healthRaw, catCfg, providersMap] = await Promise.all([
    listIptvSourcesRaw(),
    storeGet(KEY_DISABLED_CHANNELS, {}),
    storeGet(KEY_CHANNEL_HEALTH, { channels: [] }),
    getCategoriesConfig(),
    getProvidersConfigMap()
  ]);

  const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
  const healthMap = new Map();
  for (const h of Array.isArray(healthRaw?.channels) ? healthRaw.channels : []) {
    if (h?.id) healthMap.set(h.id, h);
  }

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

  const ensureCatEntry = (catName, kind, isAdult, providerLabel) => {
    let entry = categoriesSummary.get(catName);
    if (!entry) {
      entry = {
        key: catName,
        displayLabel: catCfg.renamed?.[catName] || catName,
        kind,
        isAdult: Boolean(isAdult),
        enabled: !catCfg.disabled?.[catName],
        total: 0,
        online: 0,
        dead: 0,
        providers: new Set()
      };
      categoriesSummary.set(catName, entry);
    }
    if (providerLabel) entry.providers.add(providerLabel);
    return entry;
  };

  const considerItem = (ch) => {
    if (cType === "adult" && !ch.isAdult) return;
    if ((cType === "live" || cType === "vod" || cType === "series") && ch.isAdult && providerFilter !== "adult" && categoryFilter === "all") {
      // still count adult categories in summary, and keep adult items accessible when filtered
    }
    const h = healthMap.get(ch.id);
    const isDeleted = Boolean(disabledMap[ch.id]);
    const healthStatus = isDeleted ? "disabled" : (h?.status || "untested");
    const catName = String(ch.group || ch.category || "Live TV").trim();

    const prevCat = ensureCatEntry(catName, ch.mediaKind || "live", ch.isAdult, ch.providerLabel);
    prevCat.total += 1;
    if (healthStatus === "online") prevCat.online += 1;
    if (healthStatus === "dead") prevCat.dead += 1;

    totalAll += 1;

    if (providerFilter && providerFilter !== "all") {
      if (providerFilter === "adult") {
        if (!ch.isAdult && ch.providerId !== "adult") return;
      } else if (ch.providerId !== providerFilter) {
        return;
      }
    }
    if (categoryFilter && categoryFilter !== "all" && catName !== categoryFilter) return;
    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "dead" && healthStatus !== "dead") return;
      if (statusFilter === "online" && healthStatus !== "online") return;
      if (statusFilter === "disabled" && healthStatus !== "disabled") return;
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
      name: ch.name,
      mediaKind: ch.mediaKind || "live",
      isAdult: Boolean(ch.isAdult),
      category: catName,
      displayCategory: catCfg.renamed?.[catName] || catName,
      categoryEnabled: !catCfg.disabled?.[catName],
      providerId: ch.providerId,
      providerLabel: ch.providerLabel,
      providerEnabled: ch.providerEnabled,
      url: ch.url || "",
      status: healthStatus,
      kept: Boolean(h?.kept),
      reason: isDeleted ? "Masquée par admin" : (h?.reason || (ch.mediaKind === "live" ? "Non testée" : `VOD ${(ch.ext || "HD").toUpperCase()}`)),
      latencyMs: h?.latencyMs || 0
    });
  };

  // 1. Custom IPTV Sources (M3U 1, M3U 2, ...) — register full 577-category tree + hydrate selected category on demand
  for (let idx = 0; idx < iptvSources.length; idx++) {
    const src = iptvSources[idx];
    const label = `M3U ${idx + 1} · ${src.name}`;
    const pId = `iptv:${src.id}`;
    const pOn = src.enabled !== false;

    const catsTree = await getIptvCategoriesTree(src);
    if (includeLive) {
      for (const c of catsTree.live || []) {
        if (cType === "adult" && !c.isAdult) continue;
        ensureCatEntry(c.category_name, "live", c.isAdult, label);
      }
    }
    if (includeVod) {
      for (const c of catsTree.vod || []) {
        if (cType === "adult" && !c.isAdult) continue;
        ensureCatEntry(c.category_name, "vod", c.isAdult, label);
      }
    }
    if (includeSeries) {
      for (const c of catsTree.series || []) {
        if (cType === "adult" && !c.isAdult) continue;
        ensureCatEntry(c.category_name, "series", c.isAdult, label);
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

  // 3. Previously scanned EasyPlay / Adult channels from health report
  if (includeLive) {
    const seenIds = new Set(filtered.map((c) => c.id));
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

  const totalPages = Math.max(1, Math.ceil(filtered.length / safePerPage));
  const safePage = Math.max(1, Math.min(totalPages, reqPage));
  const startIdx = (safePage - 1) * safePerPage;

  const categories = [...categoriesSummary.values()]
    .map((cat) => ({
      ...cat,
      providers: [...cat.providers]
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
