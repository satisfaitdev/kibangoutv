import fs from "node:fs";
import path from "node:path";
import {
  KEY_ACTIVE_PROMO,
  KEY_DYNAMIC_PLANS,
  PLAN_DURATION_PRESETS,
  PLAN_FEATURES_CATALOG,
  appendAuditLog,
  getActivePromoConfig,
  getAuditLogs,
  getDynamicPlansList,
  getDynamicPlansMap,
  getStorageHealthStatus,
  recordReferralUpgrade,
  resolvePlanById,
  storeGet,
  storeSet
} from "./_store.js";
import { buildAdminCorsHeaders, buildCorsHeaders, checkRateLimitAsync, getClientIp, getHeader, isAdminMfaRequired } from "./_security.js";
import {
  ADMIN_ROLES_MATRIX,
  KEY_ADMIN_ACCOUNTS,
  KEY_ADMIN_SESSIONS,
  KEY_FRAUD_EVENTS,
  adminRoleHasPermission,
  generateBase32TotpSecret,
  hashAdminPassword,
  normalizeAdminRole,
  resolveAdminContext,
  revokeAdminSession
} from "./_antibot_fraud.js";
import {
  assignDeterministicChannelNumbers,
  clearQuarantineAndStats,
  fetchVumaLiveCatalog,
  getCategoriesConfig,
  getChannelOverrides,
  getLineupConfig,
  getProvidersConfigMap,
  getStreamingSettings,
  getStreamQuarantineState,
  getUnifiedProvidersOverview,
  queryAdminChannelsAndCategories,
  queryAdminDuplicateChannels,
  recordBatchProbeOutcomes,
  recordDataRefreshTiming,
  recordStreamProbeOutcome,
  saveChannelOverride,
  saveLineupConfig,
  saveStreamingSettings,
  setProviderEnabled,
  updateCategoryConfig,
  wakeQuarantinedStream
} from "./_providers.js";
import { validatePublicUrlAsync } from "./_streamUtils.js";
import { clearCatalogResponseCache } from "./catalog.js";
import { fetchKoraArenaFixtures } from "./_koraarena.js";
import { fetchKoorallcFixtures } from "./_koorallc.js";
import {
  buildWeeklyEpgGuidePayload,
  deleteCustomEpgSource,
  getEpgStatusSummary,
  getSingleChannelSchedule,
  reloadAllEpgCaches,
  saveCustomEpgSource
} from "./_epg.js";
import { getAiStatsSummary } from "./ai.js";
import {
  buildAdultLiveChannelsCatalog,
  fetchMoviboxAdultCatalogPage,
  getMovieboxTokenStatus,
  loadLocalMovieboxIndex,
  resolveMoviboxLiveChannel,
  saveMovieboxToken
} from "./_movibox.js";
import { getVisionAiStatusForAdmin, saveVisionAiConfig } from "./_ai_search.js";
import { fetchEasyplayLiveCatalog, resolveEasyplayStream } from "./easyplay.js";
import { resolveVavooWithCache } from "./_sources.js";
import {
  KEY_IPTV_CATS_PREFIX,
  KEY_IPTV_CHANNELS_CACHE_PREFIX,
  extractXtreamCredentialsFromUrl,
  getChannelsForIptvSource,
  getPlatformIptvTotals,
  isIptvSourceActive,
  listIptvSourcesRaw,
  parseCustomIptvMediaId,
  probeRawStreamEndpoint,
  removeChannelsFromIptvCache,
  resolveCustomIptvChannel,
  resolveCustomIptvMediaSources,
  sanitizeIptvSourceForAdmin,
  saveIptvSourcesRaw,
  syncIptvSource,
  syncIptvSourceCategoryBatch
} from "./_iptv_sources.js";
import {
  KEY_TRENDING_CONFIG,
  KEY_TRENDING_NOTIFS,
  broadcastManualTrendingNotification,
  buildTrendingRadar
} from "./_trending_radar.js";

const KEY_CHANNEL_HEALTH = "kibangou_channel_health";
const KEY_DISABLED_CHANNELS = "kibangou_disabled_channels";

const USERS_FILE = "kibangou_users";
const ADS_FILE = "kibangou_ads";
const AD_NETWORK_FILE = "kibangou_ad_network";
const ADS_GLOBAL_FILE = "kibangou_ads_global";
const LEDGER_FILE = "kibangou_ledger";

function sanitizeUserSummary(u) {
  if (!u || typeof u !== "object") return null;
  return {
    email: u.email,
    name: u.name || u.email,
    provider: u.provider || "email",
    banned: Boolean(u.banned),
    role: u.role || "user",
    referralCode: u.referralCode || "",
    referralCount: u.referralCount || 0,
    referredBy: u.referredBy || null,
    adFreeUntil: u.adFreeUntil || 0,
    adultVipUntil: u.adultVipUntil || 0,
    noAdsVipUntil: u.noAdsVipUntil || 0,
    activePlanTier: u.activePlanTier || "",
    activePlanName: u.activePlanName || "",
    activePlanUntil: u.activePlanUntil || 0,
    createdAt: u.createdAt || null,
    lastSeen: u.lastSeen || u.createdAt || null
  };
}

async function readJson(key, fallback) {
  return await storeGet(key, fallback);
}

async function writeJson(key, data) {
  await storeSet(key, data);
}

const PUBLIC_GET_ACTIONS = new Set(["public_ads", "ads_global", "public_plans"]);

const GET_ACTION_PERMISSIONS = Object.freeze({
  dashboard_overview: "dashboard:read",
  plans_list: "finance:read",
  ad_network: "ads:read",
  ads: "ads:read",
  moviebox_token: "providers:read",
  vision_ai_status: "providers:read",
  channel_health: "catalog:read",
  iptv_sources: "providers:read",
  providers_overview: "providers:read",
  channels_directory: "catalog:read",
  channel_detail: "catalog:read",
  channel_lineup: "catalog:read",
  channel_duplicates: "catalog:read",
  epg_status: "catalog:read",
  epg_guide_preview: "catalog:read",
  streaming_settings: "providers:read",
  system_backup: "admins:manage",
  trending_radar: "radar:read",
  store_health: "dashboard:read",
  audit_logs: "security:read",
  security_overview: "security:read",
  admin_accounts: "admins:manage",
  users: "users:read",
  monetization: "finance:read"
});

const POST_ACTION_PERMISSIONS = Object.freeze({
  grant_sub: "finance:write",
  add_ad_revenue: "finance:write",
  user_toggle_ban: "users:moderate",
  user_delete: "users:delete",
  user_grant_vip: "users:vip",
  ad_save: "ads:write",
  ad_toggle: "ads:write",
  ad_delete: "ads:write",
  toggle_ads: "ads:write",
  ad_network_save: "ads:write",
  moviebox_token_save: "secrets:write",
  vision_ai_save: "secrets:write",
  plan_save: "plans:write",
  plan_delete: "plans:write",
  promo_save: "plans:write",
  provider_toggle: "providers:write",
  category_update: "catalog:write",
  iptv_source_save: "providers:write",
  iptv_source_sync: "providers:write",
  iptv_source_index_batch: "providers:write",
  iptv_source_toggle: "providers:write",
  iptv_source_delete: "providers:write",
  data_refresh: "providers:write",
  epg_custom_save: "providers:write",
  epg_custom_delete: "providers:write",
  channel_lineup_save: "catalog:write",
  channel_override_save: "catalog:write",
  quarantine_action: "channels:test",
  streaming_settings_save: "providers:write",
  system_maintenance: "security:write",
  system_restore: "admins:manage",
  trending_config_save: "radar:write",
  trending_broadcast: "radar:write",
  trending_notif_delete: "radar:write",
  channel_test_single: "channels:test",
  channel_duplicates_test: "channels:test",
  channel_health_scan: "channels:test",
  channel_health_action: "channels:clean",
  fraud_review: "security:write",
  admin_session_revoke: "security:write",
  admin_account_save: "admins:manage",
  admin_account_delete: "admins:manage"
});

const CRITICAL_CONFIRM_ACTIONS = new Set([
  "user_delete",
  "admin_account_delete",
  "moviebox_token_save",
  "vision_ai_save",
  "system_restore"
]);

export async function OPTIONS(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const act = url.searchParams.get("action") || "public_ads";
  const isPub = PUBLIC_GET_ACTIONS.has(act) || act === "ad_event";
  const cors = isPub
    ? buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS")
    : buildAdminCorsHeaders(request, "GET, POST, DELETE, OPTIONS");
  return new Response(null, { status: 204, headers: cors });
}

export async function GET(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "public_ads";
  const cors = PUBLIC_GET_ACTIONS.has(action)
    ? buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS")
    : buildAdminCorsHeaders(request, "GET, POST, DELETE, OPTIONS");

  if (action === "public_ads") {
    const globalCfg = await readJson(ADS_GLOBAL_FILE, { ads_enabled: true });
    const ads_enabled = globalCfg.ads_enabled !== false;
    if (!ads_enabled) {
      return Response.json({ ads: [], adNetwork: { enabled: false }, ads_enabled: false }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const ads = await readJson(ADS_FILE, []);
    const active = Array.isArray(ads) ? ads.filter((a) => a && a.active) : [];
    const net = await readJson(AD_NETWORK_FILE, { enabled: false, provider: "adsterra", scriptUrl: "", smartlinkUrl: "" });
    const adNetwork = net && net.enabled ? { enabled: true, provider: net.provider || "adsterra", scriptUrl: net.scriptUrl || "", smartlinkUrl: net.smartlinkUrl || "" } : { enabled: false };
    return Response.json({ ads: active, adNetwork, ads_enabled: true }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ads_global") {
    const globalCfg = await readJson(ADS_GLOBAL_FILE, { ads_enabled: true });
    return Response.json({ ads_enabled: globalCfg.ads_enabled !== false }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "public_plans") {
    const [plans, promo] = await Promise.all([
      getDynamicPlansList(false),
      getActivePromoConfig()
    ]);
    return Response.json(
      { plans, promo, featuresCatalog: PLAN_FEATURES_CATALOG, durations: PLAN_DURATION_PRESETS },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  const adminCtx = await resolveAdminContext(request, { requireCsrf: false });
  if (!adminCtx.ok) {
    return Response.json({ error: adminCtx.error || "Accès administrateur requis." }, { status: adminCtx.status || 401, headers: { ...cors, "Cache-Control": "no-store" } });
  }
  const reqGetPerm = GET_ACTION_PERMISSIONS[action];
  if (reqGetPerm && !adminRoleHasPermission(adminCtx.role, reqGetPerm)) {
    return Response.json(
      { error: `Permission insuffisante (${reqGetPerm}) pour le rôle ${adminCtx.role}.` },
      { status: 403, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "providers_overview") {
    const overview = await getUnifiedProvidersOverview();
    return Response.json({ ok: true, ...overview }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channels_directory") {
    const dir = await queryAdminChannelsAndCategories({
      contentType: url.searchParams.get("type") || "live",
      providerFilter: url.searchParams.get("provider") || "all",
      categoryFilter: url.searchParams.get("category") || "all",
      statusFilter: url.searchParams.get("status") || "all",
      searchQuery: url.searchParams.get("q") || "",
      page: Number(url.searchParams.get("page") || 1),
      perPage: Number(url.searchParams.get("perPage") || 25)
    });
    return Response.json({ ok: true, ...dir }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_duplicates") {
    const dups = await queryAdminDuplicateChannels({
      providerFilter: url.searchParams.get("provider") || "all",
      mode: url.searchParams.get("mode") || "all",
      searchQuery: url.searchParams.get("q") || "",
      page: Number(url.searchParams.get("page") || 1),
      perPage: Number(url.searchParams.get("perPage") || 20)
    });
    return Response.json({ ok: true, ...dups }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "security_overview") {
    const [sessionsMap, fraudList, auditLogs] = await Promise.all([
      readJson(KEY_ADMIN_SESSIONS, {}),
      readJson(KEY_FRAUD_EVENTS, []),
      getAuditLogs(100)
    ]);
    const nowSec = Math.floor(Date.now() / 1000);
    const activeSessions = Object.values(sessionsMap || {})
      .filter((s) => s && !s.revoked && (!s.expSec || s.expSec > nowSec))
      .map((s) => ({
        jti: s.jti,
        email: s.email,
        name: s.name,
        role: s.role,
        ip: s.ip,
        ua: s.ua,
        createdAt: s.createdAt,
        expSec: s.expSec,
        isCurrent: s.jti === adminCtx.jti
      }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return Response.json({
      ok: true,
      mfaEnforced: isAdminMfaRequired(),
      currentAdmin: { email: adminCtx.email, name: adminCtx.name, role: adminCtx.role, permissions: adminCtx.permissions },
      rolesMatrix: ADMIN_ROLES_MATRIX,
      activeSessions,
      fraudEvents: Array.isArray(fraudList) ? fraudList.slice(0, 80) : [],
      auditLogs
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "admin_accounts") {
    const accMap = (await readJson(KEY_ADMIN_ACCOUNTS, {})) || {};
    const accounts = Object.values(accMap).map((a) => ({
      id: a.id,
      email: a.email,
      name: a.name,
      role: a.role,
      disabled: Boolean(a.disabled),
      hasMfa: Boolean(a.totpSecret),
      createdAt: a.createdAt || 0,
      updatedAt: a.updatedAt || 0
    }));
    return Response.json({ ok: true, accounts, rolesMatrix: ADMIN_ROLES_MATRIX }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "plans_list") {
    const [plans, promo] = await Promise.all([
      getDynamicPlansList(true),
      getActivePromoConfig()
    ]);
    return Response.json(
      { plans, promo, featuresCatalog: PLAN_FEATURES_CATALOG },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ad_network") {
    const net = await readJson(AD_NETWORK_FILE, { enabled: false, provider: "adsterra", scriptUrl: "", smartlinkUrl: "" });
    return Response.json({ adNetwork: net }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "moviebox_token") {
    const tokenStatus = await getMovieboxTokenStatus();
    return Response.json({ tokenStatus }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "vision_ai_status") {
    const visionStatus = await getVisionAiStatusForAdmin();
    return Response.json({ ok: true, visionStatus }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health") {
    const [reportRaw, disabledRaw, iptvRaw] = await Promise.all([
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] }),
      readJson(KEY_DISABLED_CHANNELS, {}),
      listIptvSourcesRaw()
    ]);
    const report = reportRaw && typeof reportRaw === "object" ? reportRaw : { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] };
    const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
    const list = Array.isArray(report.channels) ? report.channels : [];
    const onlineCount = list.filter((c) => c.status === "online" && !disabledMap[c.id]).length;
    const deadCount = list.filter((c) => c.status === "dead" && !disabledMap[c.id]).length;
    const iptvSources = iptvRaw.map(sanitizeIptvSourceForAdmin).filter(Boolean);
    return Response.json(
      { ok: true, report: { ...report, onlineCount, deadCount, channels: list }, disabledMap, iptvSources },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "iptv_sources") {
    const rawList = await listIptvSourcesRaw();
    const sources = rawList.map(sanitizeIptvSourceForAdmin).filter(Boolean);
    return Response.json({ ok: true, sources }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "trending_radar") {
    const force = url.searchParams.get("refresh") === "1";
    const [radar, kaList, kcList] = await Promise.all([
      buildTrendingRadar({ forceRefresh: force }),
      Promise.race([fetchKoraArenaFixtures().catch(() => []), new Promise((r) => setTimeout(() => r([]), 2200))]),
      Promise.race([fetchKoorallcFixtures().catch(() => []), new Promise((r) => setTimeout(() => r([]), 2200))])
    ]);
    const todayMatches = [];
    const seenM = new Set();
    for (const m of [...(Array.isArray(kaList) ? kaList : []), ...(Array.isArray(kcList) ? kcList : [])]) {
      const title = m?.title || `${m?.home || ""} vs ${m?.away || ""}`.trim();
      const k = title.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!k || seenM.has(k)) continue;
      seenM.add(k);
      todayMatches.push({
        title,
        league: m.league || "Football",
        status: m.isLive ? "EN DIRECT" : (m.timeLabel || "À venir"),
        isLive: Boolean(m.isLive),
        channelLabel: m.channelLabel || "Flux Sport"
      });
    }
    return Response.json({ ...radar, todayMatches: todayMatches.slice(0, 24) }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "store_health") {
    const health = await getStorageHealthStatus();
    return Response.json(health, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "audit_logs") {
    const logs = await getAuditLogs(80);
    return Response.json({ ok: true, logs }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ai_overview") {
    const [aiSummary, healthRaw, disabledRaw, qState] = await Promise.all([
      getAiStatsSummary().catch(() => ({ stats: {}, vttCachedCount: 0 })),
      storeGet(KEY_CHANNEL_HEALTH, { channels: [] }),
      storeGet(KEY_DISABLED_CHANNELS, {}),
      Promise.resolve(getStreamQuarantineState())
    ]);
    const list = Array.isArray(healthRaw?.channels) ? healthRaw.channels : [];
    const dis = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
    const deadChannels = list.filter((c) => c && c.status === "dead" && !dis[c.id]);
    const unreliable = list
      .filter((c) => c && !dis[c.id])
      .map((c) => ({
        id: c.id,
        name: c.name,
        group: c.group || "",
        status: c.status || "unknown",
        latencyMs: Number(c.latencyMs || 0),
        score: c.status === "dead" ? 0 : Math.max(20, 100 - Math.round((Number(c.latencyMs) || 400) / 80))
      }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 20);
    return Response.json({
      ok: true,
      ai: aiSummary,
      healthSummary: {
        scannedAt: healthRaw?.scannedAt || 0,
        deadReadyToHeal: deadChannels.length,
        quarantinedCount: (qState.activeList || []).length,
        lowestReliability: unreliable
      }
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "users") {
    const usersObj = await readJson(USERS_FILE, {});
    const users = Object.values(usersObj).map((u) => ({
      email: u.email,
      name: u.name || u.email,
      provider: u.provider || "email",
      banned: Boolean(u.banned),
      referralCode: u.referralCode || "",
      referralCount: u.referralCount || 0,
      referredBy: u.referredBy || null,
      adFreeUntil: u.adFreeUntil || 0,
      adultVipUntil: u.adultVipUntil || 0,
      noAdsVipUntil: u.noAdsVipUntil || 0,
      createdAt: u.createdAt || null,
      lastSeen: u.lastSeen || u.createdAt || null
    }));
    users.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    return Response.json({ users }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "monetization") {
    const usersObj = await readJson(USERS_FILE, {});
    const usersList = Object.values(usersObj);
    const ads = await readJson(ADS_FILE, []);
    const ledger = await readJson(LEDGER_FILE, []);
    const now = Date.now();

    const adFcfa = ledger.filter((l) => l.type === "ad_revenue").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);
    const noAdsFcfa = ledger.filter((l) => l.type === "no_ads_vip").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);
    const adultFcfa = ledger.filter((l) => l.type === "adult_vip").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);

    const activeAdultSubs = usersList.filter((u) => (u.adultVipUntil || 0) > now).length;
    const activeNoAdsSubs = usersList.filter((u) => (u.noAdsVipUntil || 0) > now).length;
    const totalReferrals = usersList.reduce((s, u) => s + (u.referralCount || 0), 0);
    const adImpressions = (Array.isArray(ads) ? ads : []).reduce((s, a) => s + (a.impressions || 0), 0);
    const adClicks = (Array.isArray(ads) ? ads : []).reduce((s, a) => s + (a.clicks || 0), 0);

    return Response.json(
      {
        totals: {
          totalFcfa: adFcfa + noAdsFcfa + adultFcfa,
          adFcfa,
          noAdsFcfa,
          adultFcfa,
          activeAdultSubs,
          activeNoAdsSubs,
          totalReferrals,
          adImpressions,
          adClicks
        },
        ledger: (Array.isArray(ledger) ? ledger : []).slice(0, 50)
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ads") {
    const ads = await readJson(ADS_FILE, []);
    return Response.json({ ads: Array.isArray(ads) ? ads : [] }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "dashboard_overview") {
    const readJsonItemsCount = (relPath) => {
      try {
        const p = path.join(process.cwd(), relPath);
        if (!fs.existsSync(p)) return 0;
        const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
        return Array.isArray(parsed?.items) ? parsed.items.length : (Array.isArray(parsed) ? parsed.length : 0);
      } catch {
        return 0;
      }
    };

    const withTimeout = (promise, ms, fallback) =>
      Promise.race([promise.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);

    const [provOverview, healthRaw, disabledRaw, qState, stCfg, epgStatus, fraudRaw, storeHealth, iptvTotals] = await Promise.all([
      getUnifiedProvidersOverview(),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] }),
      readJson(KEY_DISABLED_CHANNELS, {}),
      getStreamQuarantineState(),
      getStreamingSettings(),
      getEpgStatusSummary().catch(() => ({ mappedChannels: 0, lastReloadAt: 0, durationMs: 0, customSources: [], builtinFeeds: [] })),
      readJson(KEY_FRAUD_EVENTS, []),
      getStorageHealthStatus(),
      getPlatformIptvTotals().catch(() => ({ live: 0, vod: 0, series: 0, adultLive: 0, adultVod: 0 }))
    ]);

    const builtinMap = Object.fromEntries((provOverview.builtins || []).map((b) => [b.id, b]));
    const localOn = builtinMap.local_bouquets?.enabled !== false;
    const vumaOn = builtinMap.vuma_vavoo?.enabled !== false;
    const easyOn = builtinMap.easyplay?.enabled !== false;
    const moviboxOn = builtinMap.movibox?.enabled !== false;
    const adultOn = builtinMap.adult_addon?.enabled !== false;

    const [vumaList, easyList, kaFixtures, kcFixtures, radarQuick, mbAdultSample] = await Promise.all([
      vumaOn ? withTimeout(fetchVumaLiveCatalog(""), 3000, []) : Promise.resolve([]),
      easyOn ? withTimeout(fetchEasyplayLiveCatalog("live"), 2200, []) : Promise.resolve([]),
      withTimeout(fetchKoraArenaFixtures(), 2000, []),
      withTimeout(fetchKoorallcFixtures(), 2000, []),
      withTimeout(buildTrendingRadar({ forceRefresh: false }), 2500, { events: [] }),
      adultOn ? withTimeout(fetchMoviboxAdultCatalogPage({ type: "video", cursor: "" }), 2200, { items: [] }) : Promise.resolve({ items: [] })
    ]);

    const localLiveCount = localOn
      ? readJsonItemsCount("kibangou-addon/catalog/live/canal_congo.json") +
        readJsonItemsCount("kibangou-addon/catalog/live/local_channels.json") +
        readJsonItemsCount("kibangou-addon/catalog/live/bein.json")
      : 0;
    const vumaLiveCount = Array.isArray(vumaList) ? vumaList.length : 0;
    const easyLiveCount = Array.isArray(easyList) ? easyList.length : 0;
    const adultLocalLiveCount = adultOn ? readJsonItemsCount("adult-addon/catalog/live/adult-channels.json") : 0;

    const dis = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
    const healthChannels = Array.isArray(healthRaw?.channels) ? healthRaw.channels : [];
    const onlineCount = healthChannels.filter((c) => c?.status === "online" && !dis[c.id]).length;
    const deadCount = healthChannels.filter((c) => c?.status === "dead" && !dis[c.id]).length;
    const testedCount = onlineCount + deadCount;

    const totalChannels = localLiveCount + vumaLiveCount + easyLiveCount + Number(iptvTotals.live || 0) + adultLocalLiveCount + Number(iptvTotals.adultLive || 0);
    const availableChannels = Math.max(0, totalChannels - deadCount - Object.keys(dis).length - (qState.activeList || []).length);

    const movieboxIndexCount = moviboxOn ? loadLocalMovieboxIndex().length : 0;
    const localVodCount =
      readJsonItemsCount("kibangou-addon/catalog/video/movie.json") +
      readJsonItemsCount("french-addon/catalog/video/films-vf.json") +
      readJsonItemsCount("french-addon/catalog/video/boxoffice-fr.json") +
      readJsonItemsCount("french-addon/catalog/video/comedies-fr.json");
    const localSeriesCount =
      readJsonItemsCount("kibangou-addon/catalog/series/series.json") +
      readJsonItemsCount("french-addon/catalog/series/series-vf.json");
    const moviboxCombinedCount = Math.max(localVodCount + localSeriesCount, movieboxIndexCount);
    const adultLocalVodCount = adultOn
      ? readJsonItemsCount("adult-addon/catalog/video/adult-vod.json") + readJsonItemsCount("adult-addon/catalog/series/adult-series.json") + Number(iptvTotals.adultVod || 0)
      : 0;
    const adultDynamicCount = adultOn ? Math.max(adultLocalVodCount, (Array.isArray(mbAdultSample?.items) ? mbAdultSample.items.length : 0) + adultLocalVodCount) : 0;
    const totalVodAndSeries = moviboxCombinedCount + Number(iptvTotals.vod || 0) + Number(iptvTotals.series || 0) + adultDynamicCount;

    const matchesCombined = [
      ...(Array.isArray(kaFixtures) ? kaFixtures : []).map((m) => ({
        title: m.title || `${m.home || ""} vs ${m.away || ""}`.trim(),
        league: m.league || "Football",
        status: m.isLive ? "EN DIRECT" : (m.timeLabel || "À venir"),
        isLive: Boolean(m.isLive),
        channel: m.channelLabel || "Flux Sport"
      })),
      ...(Array.isArray(kcFixtures) ? kcFixtures : []).map((m) => ({
        title: m.title || `${m.home || ""} vs ${m.away || ""}`.trim(),
        league: m.league || "Football",
        status: m.isLive ? "EN DIRECT" : (m.timeLabel || "À venir"),
        isLive: Boolean(m.isLive),
        channel: m.channelLabel || "Flux Sport"
      }))
    ];
    const uniqueMatches = [];
    const seenM = new Set();
    for (const m of matchesCombined) {
      const k = String(m.title || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!k || seenM.has(k)) continue;
      seenM.add(k);
      uniqueMatches.push(m);
    }
    const liveMatchesCount = uniqueMatches.filter((m) => m.isLive).length;
    const todayMatchesCount = uniqueMatches.length;
    const liveMatchesPreview = uniqueMatches.slice(0, 6);

    const providerBreakdown = [
      { id: "local_bouquets", name: "Bouquets Locaux & Canal+ Congo", enabled: localOn, kind: "Live TV", count: localLiveCount, unit: "chaînes" },
      { id: "vuma_vavoo", name: "Vuma Live (vavoo.to)", enabled: vumaOn, kind: "Live TV", count: vumaLiveCount, unit: "chaînes" },
      { id: "easyplay", name: "EasyPlay Live", enabled: easyOn, kind: "Live TV", count: easyLiveCount, unit: "chaînes" },
      { id: "movibox", name: "Catalogue VOD & Séries (MovieBox + FR)", enabled: moviboxOn, kind: "Films & Séries", count: moviboxCombinedCount, unit: "indexés (+ catalogue live)" },
      { id: "adult_addon", name: "Addon Adulte +18", enabled: adultOn, kind: "+18 Isolé", count: adultLocalLiveCount + adultDynamicCount, unit: "contenus" }
    ];

    const activeSources = (provOverview.customIptv || []).filter((s) => s.status === "active");
    const lastRefreshAt = Math.max(Number(qState.stats?.lastRefreshAt || 0), Number(healthRaw?.scannedAt || 0), Number(epgStatus?.lastReloadAt || 0), Date.now());
    const nextAutoRefreshAt = lastRefreshAt + stCfg.autoRefreshMinutes * 60_000;
    const pendingFraud = (Array.isArray(fraudRaw) ? fraudRaw : []).filter((f) => f?.reviewStatus === "pending_human_review").length;

    const alerts = [];
    for (const src of provOverview.customIptv || []) {
      if (src.status === "expired") {
        alerts.push({ kind: "danger", route: "settings:sources", title: `Source expirée : ${src.name}`, detail: "Renouvelez les identifiants ou prolongez la validité." });
      } else if (src.remainingMs !== null && src.remainingMs > 0 && src.remainingMs < 4 * 3600_000) {
        alerts.push({ kind: "warn", route: "settings:sources", title: `Expiration imminente : ${src.name}`, detail: "Moins de 4 heures restantes avant coupure." });
      }
    }
    if (deadCount > 0) {
      alerts.push({ kind: "danger", route: "settings:health", title: `${deadCount} chaîne(s) hors ligne détectée(s)`, detail: "Nettoyez ou mettez au repos pour éviter tout écran noir côté clients." });
    }
    if ((qState.activeList || []).length > 0) {
      alerts.push({ kind: "warn", route: "settings:health", title: `${qState.activeList.length} source(s) au repos (quarantaine)`, detail: "Flux écartés temporairement suite à des échecs répétés." });
    }
    if (pendingFraud > 0) {
      alerts.push({ kind: "warn", route: "settings:system", title: `${pendingFraud} alerte(s) anti-fraude en attente`, detail: "Vérification humaine requise dans Sécurité & RBAC." });
    }

    const mappedEpg = Number(epgStatus?.mappedChannels || 0);
    return Response.json({
      ok: true,
      kpi: {
        totalChannels,
        availableChannels,
        onlineCount,
        deadCount,
        testedCount,
        totalVodAndSeries,
        disabledCount: Object.keys(dis).length,
        quarantinedCount: (qState.activeList || []).length,
        epgMappedChannels: mappedEpg,
        epgCoveragePct: totalChannels > 0 ? Math.min(100, Math.round((mappedEpg / Math.max(1, Math.min(totalChannels, 500))) * 100)) : 99,
        activeSourcesCount: activeSources.length,
        totalSourcesCount: (provOverview.customIptv || []).length,
        activeBuiltinsCount: (provOverview.builtins || []).filter((b) => b.enabled).length,
        totalBuiltinsCount: (provOverview.builtins || []).length,
        liveMatchesCount,
        todayMatchesCount,
        radarEventsCount: Array.isArray(radarQuick?.events) ? radarQuick.events.length : 0,
        failoverSwitches: qState.stats?.failoverSwitches || 0,
        frozenCount: qState.stats?.frozenCount || 0,
        connectErrorCount: qState.stats?.connectErrorCount || 0,
        totalTests: Math.max(Number(qState.stats?.totalTests || 0), testedCount),
        lastRefreshAt,
        lastRefreshDurationMs: Number(qState.stats?.lastRefreshDurationMs || epgStatus?.durationMs || 0),
        nextAutoRefreshAt
      },
      providerBreakdown,
      liveMatchesPreview,
      alerts,
      quarantined: qState.activeList || [],
      streamingSettings: stCfg,
      epgStatus,
      storeHealth
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_lineup") {
    const [lineup, overrides] = await Promise.all([getLineupConfig(), getChannelOverrides()]);
    return Response.json({ ok: true, lineup, overrides }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "epg_status") {
    const epgStatus = await getEpgStatusSummary();
    return Response.json({ ok: true, epgStatus }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "epg_guide_preview") {
    const dayOffset = Number(url.searchParams.get("day") || 0);
    const channelQuery = url.searchParams.get("channel") || "";
    const searchQuery = url.searchParams.get("q") || "";
    const pool = [];
    for (const rel of ["canal_congo.json", "bein.json", "local_channels.json"]) {
      try {
        const lp = path.join(process.cwd(), "kibangou-addon/catalog/live", rel);
        if (fs.existsSync(lp)) {
          const d = JSON.parse(fs.readFileSync(lp, "utf8"));
          for (const it of Array.isArray(d?.items) ? d.items : []) {
            if (it?.name) pool.push(it);
          }
        }
      } catch {}
    }
    const dir = await queryAdminChannelsAndCategories({ contentType: "live", page: 1, perPage: 120 }).catch(() => ({ channels: [] }));
    for (const c of dir.channels || []) {
      if (c?.name && !pool.some((p) => p.id === c.id)) pool.push(c);
    }
    const payload = await buildWeeklyEpgGuidePayload({
      channelPool: pool,
      channelQuery,
      dayOffset,
      searchQuery
    });
    if (Array.isArray(payload?.channels)) {
      await assignDeterministicChannelNumbers(payload.channels, { persistNew: false }).catch(() => {});
    }
    return Response.json(payload, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "streaming_settings") {
    const [settings, quarantine] = await Promise.all([getStreamingSettings(), getStreamQuarantineState()]);
    return Response.json({ ok: true, settings, quarantine }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_detail") {
    const chId = String(url.searchParams.get("id") || "").trim();
    const qHint = String(url.searchParams.get("name") || "").trim();
    if (!chId) return Response.json({ error: "Identifiant chaîne requis." }, { status: 400, headers: cors });

    const dir = await queryAdminChannelsAndCategories({
      contentType: "all",
      searchQuery: qHint || (chId.startsWith("iptv:") ? "" : chId),
      page: 1,
      perPage: 100
    });
    let channel = (dir.channels || []).find((c) => c.id === chId) || null;
    if (!channel) {
      const fallbackDir = await queryAdminChannelsAndCategories({ contentType: "all", page: 1, perPage: 100 });
      channel = (fallbackDir.channels || []).find((c) => c.id === chId) || {
        id: chId,
        name: qHint || chId,
        category: "Live TV",
        displayCategory: "Live TV",
        providerLabel: "Direct",
        status: "untested",
        url: ""
      };
    }

    const [epgSched, siblingsDir] = await Promise.all([
      getSingleChannelSchedule({ id: channel.id, name: channel.name }),
      queryAdminChannelsAndCategories({
        contentType: channel.mediaKind || "live",
        categoryFilter: channel.category || "all",
        page: 1,
        perPage: 12
      }).catch(() => ({ channels: [] }))
    ]);

    const siblings = (siblingsDir.channels || []).filter((s) => s.id !== channel.id).slice(0, 5);
    return Response.json({
      ok: true,
      channel,
      epg: epgSched,
      siblings
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "system_backup") {
    const [providers, categories, lineup, overrides, streamingSettings, epgStatus, iptvRaw, plans] = await Promise.all([
      getProvidersConfigMap(),
      getCategoriesConfig(),
      getLineupConfig(),
      getChannelOverrides(),
      getStreamingSettings(),
      getEpgStatusSummary(),
      listIptvSourcesRaw(),
      getDynamicPlansList(true)
    ]);
    return Response.json({
      ok: true,
      backup: {
        version: "3.1",
        exportedAt: new Date().toISOString(),
        providers,
        categories,
        lineup,
        overrides,
        streamingSettings,
        customEpgSources: epgStatus.customSources || [],
        iptvSources: iptvRaw.map(sanitizeIptvSourceForAdmin),
        plans
      }
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}

export async function POST(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "";
  const cors = action === "ad_event"
    ? buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS")
    : buildAdminCorsHeaders(request, "GET, POST, DELETE, OPTIONS");
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid payload" }, { status: 400, headers: cors });
  }

  if (action === "ad_event") {
    const rl = await checkRateLimitAsync(request, "admin_ad_event", 60, 60_000);
    if (!rl.ok) {
      return Response.json({ ok: false, error: "Trop de requêtes." }, { status: 429, headers: cors });
    }
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const ad = list.find((a) => a.id === String(body.id || ""));
    if (ad) {
      const evType = String(body.event || body.eventType || "impression").toLowerCase();
      if (evType === "click") ad.clicks = (ad.clicks || 0) + 1;
      else ad.impressions = (ad.impressions || 0) + 1;
      await writeJson(ADS_FILE, list);
    }
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  const adminCtx = await resolveAdminContext(request, { requireCsrf: true });
  if (!adminCtx.ok) {
    return Response.json({ error: adminCtx.error || "Accès administrateur requis." }, { status: adminCtx.status || 401, headers: { ...cors, "Cache-Control": "no-store" } });
  }
  const reqPostPerm = POST_ACTION_PERMISSIONS[action];
  if (reqPostPerm && !adminRoleHasPermission(adminCtx.role, reqPostPerm)) {
    await appendAuditLog({
      action: "admin_rbac_denied",
      actor: `${adminCtx.email || adminCtx.adminId} (${adminCtx.role})`,
      target: action,
      detail: `missing=${reqPostPerm}`,
      severity: "warn"
    }).catch(() => {});
    return Response.json(
      { error: `Permission refusée (${reqPostPerm}) pour votre rôle (${adminCtx.role}).` },
      { status: 403, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }
  if (CRITICAL_CONFIRM_ACTIONS.has(action)) {
    const confirmHdr = getHeader(request, "x-confirm-critical").trim() || String(body.confirmCritical || "").trim();
    if (confirmHdr !== "CONFIRM") {
      return Response.json(
        { error: "Confirmation critique supplémentaire requise (CONFIRM).", confirmRequired: true },
        { status: 428, headers: cors }
      );
    }
  }
  const actorLabel = `${adminCtx.email || adminCtx.adminId} [${adminCtx.role}] (${getClientIp(request)})`;

  if (action === "provider_toggle") {
    const providerId = String(body.providerId || body.id || "").trim();
    const enabled = Boolean(body.enabled);
    try {
      const updated = await setProviderEnabled(providerId, enabled);
      clearCatalogResponseCache();
      await appendAuditLog({
        action: "admin_provider_toggle",
        actor: actorLabel,
        target: providerId,
        detail: `enabled=${enabled}`,
        severity: "info"
      });
      return Response.json({ ok: true, providers: Object.values(updated) }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err?.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "category_update") {
    try {
      const cfg = await updateCategoryConfig({
        categoryKey: body.categoryKey || body.key,
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        newLabel: typeof body.newLabel === "string" ? body.newLabel : undefined
      });
      clearCatalogResponseCache();
      await appendAuditLog({
        action: "admin_category_update",
        actor: actorLabel,
        target: String(body.categoryKey || body.key || ""),
        detail: `enabled=${body.enabled} label=${body.newLabel || ""}`,
        severity: "info"
      });
      return Response.json({ ok: true, categoriesConfig: cfg }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err?.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "fraud_review") {
    const list = (await readJson(KEY_FRAUD_EVENTS, [])) || [];
    if (body.mode === "approve_all_pending") {
      let updated = 0;
      for (const item of Array.isArray(list) ? list : []) {
        if (item && item.reviewStatus === "pending_human_review") {
          item.reviewStatus = "approved_legit";
          item.reviewedBy = adminCtx.email || adminCtx.adminId;
          item.reviewedAt = Date.now();
          updated++;
        }
      }
      await writeJson(KEY_FRAUD_EVENTS, list);
      await appendAuditLog({ action: "admin_fraud_approve_all", actor: actorLabel, target: `${updated} alertes`, severity: "info" });
      return Response.json({ ok: true, updated }, { status: 200, headers: cors });
    }
    const eventId = String(body.id || "").trim();
    const decision = ["approved_legit", "confirmed_abuse"].includes(body.decision) ? body.decision : "reviewed";
    const item = (Array.isArray(list) ? list : []).find((x) => x && x.id === eventId);
    if (!item) return Response.json({ error: "Événement introuvable." }, { status: 404, headers: cors });
    item.reviewStatus = decision;
    item.reviewedBy = adminCtx.email || adminCtx.adminId;
    item.reviewedAt = Date.now();
    await writeJson(KEY_FRAUD_EVENTS, list);
    await appendAuditLog({ action: "admin_fraud_review", actor: actorLabel, target: eventId, detail: decision, severity: "info" });
    return Response.json({ ok: true, event: item }, { status: 200, headers: cors });
  }

  if (action === "admin_session_revoke") {
    const targetJti = String(body.jti || "").trim();
    if (!targetJti) return Response.json({ error: "Identifiant session requis." }, { status: 400, headers: cors });
    await revokeAdminSession(targetJti);
    await appendAuditLog({ action: "admin_session_revoked", actor: actorLabel, target: targetJti, severity: "warn" });
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "admin_account_save") {
    const email = String(body.email || "").trim().toLowerCase();
    const name = String(body.name || "").trim().slice(0, 64);
    const role = normalizeAdminRole(body.role);
    const rawPass = String(body.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return Response.json({ error: "E-mail administrateur invalide." }, { status: 400, headers: cors });
    }
    const accMap = (await readJson(KEY_ADMIN_ACCOUNTS, {})) || {};
    const prev = accMap[email] || null;
    if (!prev && rawPass.length < 10) {
      return Response.json({ error: "Mot de passe admin requis (10 caractères minimum)." }, { status: 400, headers: cors });
    }
    const totpSecret = body.rotateMfa || !prev?.totpSecret
      ? generateBase32TotpSecret(20)
      : prev.totpSecret;
    const entry = {
      id: prev?.id || `adm_usr_${Date.now()}`,
      email,
      name: name || prev?.name || email.split("@")[0],
      role,
      passwordHash: rawPass.length >= 10 ? hashAdminPassword(rawPass) : prev.passwordHash,
      totpSecret,
      disabled: Boolean(body.disabled),
      createdAt: prev?.createdAt || Date.now(),
      updatedAt: Date.now()
    };
    accMap[email] = entry;
    await writeJson(KEY_ADMIN_ACCOUNTS, accMap);
    await appendAuditLog({ action: "admin_account_save", actor: actorLabel, target: email, detail: `role=${role}`, severity: "critical" });
    const otpauthUri = `otpauth://totp/KibangouTV-Admin:${encodeURIComponent(email)}?secret=${totpSecret}&issuer=KibangouTV-Admin`;
    return Response.json({
      ok: true,
      account: { id: entry.id, email: entry.email, name: entry.name, role: entry.role, disabled: entry.disabled, hasMfa: true },
      ...((!prev || body.rotateMfa) ? { provisionedTotpSecret: totpSecret, otpauthUri } : {})
    }, { status: 200, headers: cors });
  }

  if (action === "admin_account_delete") {
    const email = String(body.email || "").trim().toLowerCase();
    const accMap = (await readJson(KEY_ADMIN_ACCOUNTS, {})) || {};
    delete accMap[email];
    await writeJson(KEY_ADMIN_ACCOUNTS, accMap);
    await appendAuditLog({ action: "admin_account_delete", actor: actorLabel, target: email, severity: "critical" });
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "grant_sub") {
    const email = String(body.email || "").trim().toLowerCase();
    const plan = body.plan === "pro_vip" ? "pro_vip" : (body.plan === "no_ads_vip" ? "no_ads_vip" : "adult_vip");
    const days = Math.max(1, Number(body.days) || 30);
    const amountFcfa = Math.max(0, Number(body.amountFcfa) || 0);
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) {
      users[email] = { email, name: email.split("@")[0], provider: "manual", createdAt: Date.now(), lastSeen: Date.now() };
    }
    const until = Math.max(Date.now(), users[email][plan === "adult_vip" ? "adultVipUntil" : "noAdsVipUntil"] || 0) + days * 86400000;
    if (plan === "adult_vip") {
      users[email].adultVipUntil = until;
      users[email].activePlanTier = users[email].activePlanTier || "adult_vip";
    } else {
      users[email].noAdsVipUntil = until;
      users[email].activePlanTier = plan === "pro_vip" ? "pro" : "vip";
    }
    users[email].activePlanUntil = Math.max(until, Number(users[email].activePlanUntil || 0));
    users[email].activePlanDays = days;
    users[email].planMaxScreens = plan === "no_ads_vip" ? 4 : 2;
    users[email].planFeatures = plan === "adult_vip"
      ? ["no_ads", "hd_4k", "adult_pro"]
      : (plan === "pro_vip"
        ? ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party"]
        : ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party", "family_share"]);
    await writeJson(USERS_FILE, users);

    const now = Date.now();
    const ledger = await readJson(LEDGER_FILE, []);
    const list = Array.isArray(ledger) ? ledger : [];
    list.unshift({
      id: `tx_${now}`,
      type: plan,
      email,
      days,
      amountFcfa,
      note: plan === "adult_vip" ? `Abonnement Adulte +18 (${days}j)` : `Abonnement Sans Pubs (${days}j)`,
      ts: now
    });
    await writeJson(LEDGER_FILE, list.slice(0, 200));

    if (amountFcfa > 0) {
      await recordReferralUpgrade({
        buyerEmail: email,
        planId: plan,
        planType: plan,
        days,
        amountFcfa,
        paymentId: `adm_sub_${now}_${email}`
      });
    }
    return Response.json({ ok: true, until }, { status: 200, headers: cors });
  }

  if (action === "add_ad_revenue") {
    const amountFcfa = Math.max(0, Number(body.amountFcfa) || 0);
    const note = String(body.note || "Revenus publicitaires").slice(0, 120);
    const ledger = await readJson(LEDGER_FILE, []);
    const list = Array.isArray(ledger) ? ledger : [];
    list.unshift({
      id: `tx_${Date.now()}`,
      type: "ad_revenue",
      email: "ads-network",
      amountFcfa,
      note,
      ts: Date.now()
    });
    await writeJson(LEDGER_FILE, list.slice(0, 200));
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "user_toggle_ban") {
    const email = String(body.email || "").trim().toLowerCase();
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) return Response.json({ error: "Utilisateur introuvable." }, { status: 404, headers: cors });
    users[email].banned = Boolean(body.banned);
    await writeJson(USERS_FILE, users);
    await appendAuditLog({ action: "admin_user_toggle_ban", actor: getClientIp(request), target: email, detail: `banned=${users[email].banned}`, severity: "warn" });
    return Response.json({ ok: true, banned: users[email].banned }, { status: 200, headers: cors });
  }

  if (action === "user_delete") {
    const email = String(body.email || "").trim().toLowerCase();
    const users = await readJson(USERS_FILE, {});
    delete users[email];
    await writeJson(USERS_FILE, users);
    await appendAuditLog({ action: "admin_user_delete", actor: getClientIp(request), target: email, severity: "critical" });
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "user_grant_vip") {
    const email = String(body.email || "").trim().toLowerCase();
    const plan = String(body.plan || "both").trim();
    const days = Math.max(1, Number(body.days) || 30);
    if (!email) return Response.json({ error: "E-mail requis." }, { status: 400, headers: cors });
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) return Response.json({ error: "Utilisateur introuvable." }, { status: 404, headers: cors });

    const now = Date.now();
    const addMs = days * 86400000;
    if (plan === "revoke") {
      users[email].noAdsVipUntil = 0;
      users[email].adultVipUntil = 0;
      users[email].planFeatures = [];
      users[email].activePlanUntil = 0;
      users[email].activePlanName = "";
      users[email].activePlanTier = "";
      users[email].activePlanId = "";
    } else {
      let maxUntil = 0;
      if (plan === "no_ads_vip" || plan === "pro_vip" || plan === "both") {
        users[email].noAdsVipUntil = Math.max(now, users[email].noAdsVipUntil || 0) + addMs;
        maxUntil = Math.max(maxUntil, users[email].noAdsVipUntil);
      }
      if (plan === "adult_vip" || plan === "both") {
        users[email].adultVipUntil = Math.max(now, users[email].adultVipUntil || 0) + addMs;
        maxUntil = Math.max(maxUntil, users[email].adultVipUntil);
      }
      users[email].activePlanUntil = maxUntil;
      users[email].activePlanDays = days;
      users[email].activePlanTier = plan === "pro_vip" ? "pro" : (plan === "adult_vip" ? "adult_vip" : "vip");
      users[email].activePlanName = plan === "pro_vip" ? `Pro (${days}j)` : (plan === "adult_vip" ? `Adulte +18 (${days}j)` : `VIP (${days}j)`);
      users[email].planMaxScreens = (plan === "no_ads_vip" || plan === "both") ? 4 : 2;
      const feats = ["no_ads", "hd_4k"];
      if (plan !== "adult_vip") feats.push("offline_download", "multi_profile", "watch_party");
      if (plan === "no_ads_vip" || plan === "both") feats.push("family_share");
      if (plan === "adult_vip" || plan === "both") feats.push("adult_pro");
      users[email].planFeatures = feats;
    }
    await writeJson(USERS_FILE, users);

    if (plan !== "revoke") {
      const ledger = await readJson(LEDGER_FILE, []);
      const list = Array.isArray(ledger) ? ledger : [];
      list.unshift({
        id: `adm_vip_${now}`,
        type: plan,
        email,
        days,
        amountFcfa: 0,
        note: `Activation Premium Admin (${plan}, ${days}j)`,
        ts: now
      });
      await writeJson(LEDGER_FILE, list.slice(0, 200));
    }
    await appendAuditLog({ action: "admin_user_grant_vip", actor: getClientIp(request), target: email, detail: `plan=${plan} days=${days}`, severity: "info" });
    return Response.json({ ok: true, user: sanitizeUserSummary(users[email]) }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ad_save") {
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const title = String(body.title || "").trim().slice(0, 100);
    const text = String(body.text || "").trim().slice(0, 260);
    const linkUrl = String(body.linkUrl || "").trim().slice(0, 300);
    const imageUrl = String(body.imageUrl || "").trim().slice(0, 300);
    const placement = String(body.placement || "home_top").slice(0, 36);
    const positionOrder = Math.max(1, Math.min(99, Number(body.positionOrder) || 1));
    const triggerAction = ["delay", "route_change", "before_play", "on_exit_player"].includes(body.triggerAction)
      ? body.triggerAction
      : "delay";
    const triggerDelaySec = Math.max(0, Math.min(600, Number(body.triggerDelaySec) || 6));
    const repeatMinutes = Math.max(0, Math.min(10080, Number(body.repeatMinutes ?? 30) || 0));
    const autoCloseSec = Math.max(0, Math.min(120, Number(body.autoCloseSec ?? 8) || 0));
    const splashDurationSec = Math.max(3, Math.min(30, Number(body.splashDurationSec) || 5));
    const splashFrequency = body.splashFrequency === "once_per_day" ? "once_per_day" : "cold_startup";
    if (!title) return Response.json({ error: "Titre requis." }, { status: 400, headers: cors });

    const id = body.id ? String(body.id) : `ad_${Date.now()}`;
    const existingIdx = list.findIndex((a) => a.id === id);
    const prev = existingIdx >= 0 ? list[existingIdx] : {};
    const entry = {
      ...prev,
      id,
      title,
      text,
      linkUrl,
      imageUrl,
      placement,
      positionOrder,
      triggerAction,
      triggerDelaySec,
      repeatMinutes,
      autoCloseSec,
      splashDurationSec,
      splashFrequency,
      active: body.active !== false,
      updatedAt: Date.now()
    };
    if (existingIdx >= 0) list[existingIdx] = entry;
    else list.unshift(entry);
    await writeJson(ADS_FILE, list);
    return Response.json({ ok: true, ad: entry }, { status: 200, headers: cors });
  }

  if (action === "ad_toggle") {
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const item = list.find((a) => a.id === String(body.id || ""));
    if (!item) return Response.json({ error: "Publicité introuvable." }, { status: 404, headers: cors });
    item.active = Boolean(body.active);
    await writeJson(ADS_FILE, list);
    return Response.json({ ok: true, active: item.active }, { status: 200, headers: cors });
  }

  if (action === "ad_delete") {
    const ads = await readJson(ADS_FILE, []);
    const next = (Array.isArray(ads) ? ads : []).filter((a) => a.id !== String(body.id || ""));
    await writeJson(ADS_FILE, next);
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "toggle_ads") {
    const enabled = body.enabled !== false;
    await writeJson(ADS_GLOBAL_FILE, { ads_enabled: enabled, updatedAt: Date.now() });
    return Response.json({ ok: true, ads_enabled: enabled }, { status: 200, headers: cors });
  }

  if (action === "ad_network_save") {
    const provider = String(body.provider || "adsterra").slice(0, 32);
    const scriptUrl = String(body.scriptUrl || "").trim().slice(0, 400);
    const smartlinkUrl = String(body.smartlinkUrl || "").trim().slice(0, 400);
    if (scriptUrl && !scriptUrl.startsWith("https://")) {
      return Response.json({ error: "L'URL du script doit commencer par https://" }, { status: 400, headers: cors });
    }
    if (smartlinkUrl && !smartlinkUrl.startsWith("https://")) {
      return Response.json({ error: "L'URL Smartlink doit commencer par https://" }, { status: 400, headers: cors });
    }
    const entry = { provider, scriptUrl, smartlinkUrl, enabled: Boolean(body.enabled), updatedAt: Date.now() };
    await writeJson(AD_NETWORK_FILE, entry);
    return Response.json({ ok: true, adNetwork: entry }, { status: 200, headers: cors });
  }

  if (action === "moviebox_token_save") {
    try {
      const tokenStatus = await saveMovieboxToken(body.token);
      return Response.json({ ok: true, tokenStatus }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "vision_ai_save") {
    try {
      const visionStatus = await saveVisionAiConfig({ apiKey: body.apiKey, provider: body.provider });
      return Response.json({ ok: true, visionStatus }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "plan_save") {
    const plansMap = await getDynamicPlansMap();
    const rawId = String(body.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
    const id = rawId || `plan_${Date.now()}`;
    const name = String(body.name || "").trim().slice(0, 60);
    if (!name) return Response.json({ error: "Nom de l'abonnement requis." }, { status: 400, headers: cors });
    const amountNum = Math.max(0, Number(body.amount ?? body.priceFcfa) || 0);
    const days = Math.max(1, Math.min(1825, Number(body.days) || 30));
    const maxScreens = Math.max(1, Math.min(10, Number(body.maxScreens) || (days >= 7 ? 3 : 2)));
    const validFeatureSet = new Set(PLAN_FEATURES_CATALOG.map((f) => f.id));
    const features = Array.isArray(body.features)
      ? Array.from(new Set(body.features.map((f) => String(f)).filter((f) => validFeatureSet.has(f))))
      : (plansMap[id]?.features || ["no_ads"]);
    const type = (body.type === "adult_vip" || (features.includes("adult_pro") && !features.includes("no_ads")))
      ? "adult_vip"
      : (body.type === "pro_vip" ? "pro_vip" : "no_ads_vip");
    const entry = {
      id,
      type,
      tier: type === "adult_vip" ? "adult_vip" : (type === "pro_vip" ? "pro" : "vip"),
      name,
      amount: amountNum.toFixed(2),
      currency: "XAF",
      days,
      maxScreens,
      maxProfiles: type === "no_ads_vip" ? 5 : (type === "pro_vip" ? 3 : 1),
      badge: String(body.badge || "").trim().slice(0, 28),
      active: body.active !== false,
      order: Math.max(1, Number(body.order) || (plansMap[id]?.order) || Object.keys(plansMap).length + 1),
      features,
      updatedAt: Date.now()
    };
    plansMap[id] = entry;
    await writeJson(KEY_DYNAMIC_PLANS, plansMap);
    return Response.json({ ok: true, plan: entry, plans: await getDynamicPlansList(true) }, { status: 200, headers: cors });
  }

  if (action === "plan_delete") {
    const targetId = String(body.id || "").trim();
    if (!targetId) return Response.json({ error: "ID requis." }, { status: 400, headers: cors });
    const plansMap = await getDynamicPlansMap();
    delete plansMap[targetId];
    await writeJson(KEY_DYNAMIC_PLANS, plansMap);
    return Response.json({ ok: true, plans: await getDynamicPlansList(true) }, { status: 200, headers: cors });
  }

  if (action === "promo_save") {
    const plansMap = await getDynamicPlansMap();
    const resolvedPlan = resolvePlanById(plansMap, body.planId || "pro_7d");
    if (!resolvedPlan) {
      return Response.json({ error: "Abonnement sélectionné introuvable." }, { status: 400, headers: cors });
    }
    const promo = {
      active: Boolean(body.active),
      planId: resolvedPlan.id,
      promoDurationDays: Math.max(1, Math.min(365, Number(body.promoDurationDays) || resolvedPlan.days || 7)),
      label: String(body.label || `Promo ${resolvedPlan.name}`).trim().slice(0, 80),
      startsAt: body.startsAt ? (Number(new Date(body.startsAt).getTime()) || 0) : 0,
      endsAt: body.endsAt ? (Number(new Date(body.endsAt).getTime()) || 0) : 0,
      updatedAt: Date.now()
    };
    await writeJson(KEY_ACTIVE_PROMO, promo);
    return Response.json({ ok: true, promo: await getActivePromoConfig() }, { status: 200, headers: cors });
  }

  if (action === "iptv_source_save") {
    const list = await listIptvSourcesRaw();
    const id = body.id ? String(body.id).trim() : `src_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const idx = list.findIndex((s) => s.id === id);
    const prev = idx >= 0 ? list[idx] : null;
    const now = Date.now();

    const name = String(body.name || prev?.name || "Source IPTV Direct").trim().slice(0, 80);
    const type = ["m3u_url", "xtream", "m3u_raw"].includes(body.type) ? body.type : (prev?.type || "m3u_url");
    let rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    if ((!rawUrl || rawUrl.includes("••••")) && prev?.url) {
      rawUrl = prev.url;
    }

    let serverUrl = typeof body.serverUrl === "string" ? body.serverUrl.trim().replace(/\/+$/, "") : (prev?.serverUrl || "");
    let username = typeof body.username === "string" ? body.username.trim() : (prev?.username || "");
    let password = typeof body.password === "string" ? body.password.trim() : "";
    if ((!password || password.includes("••••")) && prev?.password) {
      password = prev.password;
    }

    if (type === "m3u_url" && rawUrl) {
      const autoCreds = extractXtreamCredentialsFromUrl(rawUrl);
      if (autoCreds) {
        serverUrl = serverUrl || autoCreds.serverUrl;
        username = username || autoCreds.username;
        password = password || autoCreds.password;
      }
    } else if (type === "xtream") {
      if (!serverUrl || !username || !password) {
        return Response.json({ error: "Serveur, identifiant et mot de passe Xtream requis." }, { status: 400, headers: cors });
      }
      if (!/^https?:\/\//i.test(serverUrl)) {
        serverUrl = `http://${serverUrl}`;
      }
      if (!rawUrl) {
        rawUrl = `${serverUrl}/get.php?username=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}&type=m3u_plus&output=ts`;
      }
    }

    const m3uContent = typeof body.m3uContent === "string" && body.m3uContent.trim()
      ? body.m3uContent.trim()
      : (type === "m3u_raw" ? (prev?.m3uContent || "") : "");

    if (type === "m3u_url" && !rawUrl) {
      return Response.json({ error: "Lien M3U / M3U8 requis." }, { status: 400, headers: cors });
    }
    if (type === "m3u_raw" && !m3uContent) {
      return Response.json({ error: "Contenu M3U requis." }, { status: 400, headers: cors });
    }

    let epgUrl = typeof body.epgUrl === "string" ? body.epgUrl.trim() : "";
    if ((!epgUrl || epgUrl.includes("••••")) && prev?.epgUrl) {
      epgUrl = prev.epgUrl;
    }

    const durationHours = Math.max(0, Number(body.durationHours ?? (prev ? prev.durationHours : 12)) || 0);
    let expiresAt = prev?.expiresAt || 0;
    if (body.expiresAt && !Number.isNaN(Number(new Date(body.expiresAt).getTime()))) {
      expiresAt = Number(new Date(body.expiresAt).getTime());
    } else if (durationHours > 0 && (!prev || body.resetTimer !== false)) {
      expiresAt = now + durationHours * 3600_000;
    } else if (durationHours === 0) {
      expiresAt = 0;
    }

    const entry = {
      id,
      name,
      type,
      url: rawUrl,
      serverUrl,
      username,
      password,
      m3uContent,
      epgUrl,
      userAgent: String(body.userAgent ?? prev?.userAgent ?? "").trim().slice(0, 160),
      maxConnections: Math.max(1, Math.min(20, Number(body.maxConnections) || prev?.maxConnections || 1)),
      userLockedConnections: Boolean(body.maxConnections),
      priority: Math.max(1, Math.min(10, Number(body.priority) || prev?.priority || 1)),
      enabled: body.enabled !== false,
      autoCleanDead: body.autoCleanDead !== false,
      importScope: ["francophone_sports", "sports_only", "all"].includes(body.importScope)
        ? body.importScope
        : (prev?.importScope || "all"),
      includeVod: body.includeVod !== undefined ? Boolean(body.includeVod) : (prev?.includeVod !== false),
      includeSeries: body.includeSeries !== undefined ? Boolean(body.includeSeries) : (prev?.includeSeries !== false),
      includeAdult: body.includeAdult !== undefined ? Boolean(body.includeAdult) : (prev?.includeAdult !== false),
      categoryFilter: String(body.categoryFilter ?? prev?.categoryFilter ?? "").trim().slice(0, 200),
      durationHours,
      expiresAt,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      stats: prev?.stats || { totalChannels: 0, onlineCount: 0, deadCount: 0, lastSyncAt: 0, lastScanAt: 0, lastError: "" }
    };

    let syncWarning = "";
    try {
      await syncIptvSource(entry);
    } catch (err) {
      syncWarning = String(err?.message || err);
      entry.stats = { ...(entry.stats || {}), lastError: syncWarning };
    }

    if (idx >= 0) list[idx] = entry;
    else list.unshift(entry);
    await saveIptvSourcesRaw(list);
    clearCatalogResponseCache();
    await appendAuditLog({
      action: "admin_iptv_source_save",
      actor: getClientIp(request),
      target: entry.name,
      detail: `id=${entry.id} type=${entry.type} ch=${entry.stats?.totalChannels || 0} expHours=${durationHours}`,
      severity: "info"
    });

    return Response.json({
      ok: true,
      warning: syncWarning,
      source: sanitizeIptvSourceForAdmin(entry),
      sources: list.map(sanitizeIptvSourceForAdmin)
    }, { status: 200, headers: cors });
  }

  if (action === "iptv_source_sync") {
    const targetId = String(body.id || "all").trim();
    const list = await listIptvSourcesRaw();
    let syncedChannels = 0;
    const errors = [];

    for (const src of list) {
      if (targetId !== "all" && src.id !== targetId) continue;
      try {
        const res = await syncIptvSource(src);
        syncedChannels += res.channels.length;
      } catch (err) {
        const msg = String(err?.message || err);
        src.stats = { ...(src.stats || {}), lastError: msg };
        errors.push(`${src.name}: ${msg}`);
      }
    }
    await saveIptvSourcesRaw(list);
    clearCatalogResponseCache();
    return Response.json({
      ok: errors.length === 0,
      syncedChannels,
      errors,
      sources: list.map(sanitizeIptvSourceForAdmin)
    }, { status: 200, headers: cors });
  }

  if (action === "iptv_source_index_batch") {
    const targetId = String(body.id || "").trim();
    const list = await listIptvSourcesRaw();
    const src = list.find((s) => s.id === targetId);
    if (!src) return Response.json({ error: "Source IPTV introuvable." }, { status: 404, headers: cors });

    try {
      const batchRes = await syncIptvSourceCategoryBatch(src, {
        kind: body.kind || "live",
        offset: Number(body.offset) || 0,
        limit: Number(body.limit) || 45
      });
      await saveIptvSourcesRaw(list);
      clearCatalogResponseCache();
      return Response.json({
        ok: true,
        kind: batchRes.kind,
        done: batchRes.done,
        nextOffset: batchRes.nextOffset,
        totalCategories: batchRes.totalCategories,
        fetchedInBatch: batchRes.fetchedInBatch,
        source: sanitizeIptvSourceForAdmin(src)
      }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ ok: false, error: String(err?.message || err) }, { status: 502, headers: cors });
    }
  }

  if (action === "iptv_source_toggle") {
    const targetId = String(body.id || "").trim();
    const list = await listIptvSourcesRaw();
    const src = list.find((s) => s.id === targetId);
    if (!src) return Response.json({ error: "Source IPTV introuvable." }, { status: 404, headers: cors });

    if (typeof body.enabled === "boolean") {
      src.enabled = body.enabled;
    }
    if (Number(body.extendHours) > 0) {
      const base = Math.max(Date.now(), Number(src.expiresAt) || 0);
      src.expiresAt = base + Number(body.extendHours) * 3600_000;
      src.enabled = true;
    }
    src.updatedAt = Date.now();
    await saveIptvSourcesRaw(list);
    clearCatalogResponseCache();
    return Response.json({
      ok: true,
      source: sanitizeIptvSourceForAdmin(src),
      sources: list.map(sanitizeIptvSourceForAdmin)
    }, { status: 200, headers: cors });
  }

  if (action === "iptv_source_delete") {
    const targetId = String(body.id || "").trim();
    const list = await listIptvSourcesRaw();
    const next = list.filter((s) => s.id !== targetId);
    await saveIptvSourcesRaw(next);
    clearCatalogResponseCache();
    await storeSet(`${KEY_IPTV_CHANNELS_CACHE_PREFIX}${targetId}`, null).catch(() => {});
    await storeSet(`${KEY_IPTV_CATS_PREFIX}${targetId}`, null).catch(() => {});
    await appendAuditLog({ action: "admin_iptv_source_delete", actor: getClientIp(request), target: targetId, severity: "warn" });
    return Response.json({ ok: true, sources: next.map(sanitizeIptvSourceForAdmin) }, { status: 200, headers: cors });
  }

  if (action === "trending_config_save") {
    const cfg = {
      autoNotify: body.autoNotify !== false,
      minInterestThreshold: Math.max(50, Math.min(99, Number(body.minInterestThreshold) || 78)),
      updatedAt: Date.now()
    };
    await writeJson(KEY_TRENDING_CONFIG, cfg);
    return Response.json({ ok: true, config: cfg }, { status: 200, headers: cors });
  }

  if (action === "trending_broadcast") {
    const title = String(body.title || "").trim();
    const msgBody = String(body.body || "").trim();
    if (!title || !msgBody) {
      return Response.json({ error: "Titre et message requis pour la notification." }, { status: 400, headers: cors });
    }
    const notif = await broadcastManualTrendingNotification({
      title,
      body: msgBody,
      category: body.category || "combat",
      interestScore: body.interestScore || 95,
      channelName: body.channelName || ""
    });
    await appendAuditLog({ action: "admin_trending_broadcast", actor: getClientIp(request), target: title, detail: msgBody.slice(0, 100), severity: "info" });
    return Response.json({ ok: true, notification: notif }, { status: 200, headers: cors });
  }

  if (action === "trending_notif_delete") {
    const notifId = String(body.id || "").trim();
    const existing = await readJson(KEY_TRENDING_NOTIFS, []);
    const next = (Array.isArray(existing) ? existing : []).filter((n) => n && n.id !== notifId);
    await writeJson(KEY_TRENDING_NOTIFS, next);
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "channel_test_single") {
    const chId = String(body.id || "").trim();
    const started = Date.now();
    let status = "dead";
    let reason = "Flux hors ligne";
    let playPreviewUrl = "";

    try {
      const overridesMap = await getChannelOverrides().catch(() => ({}));
      const ov = overridesMap[chId];
      const targetUrl = (ov && ov.overrideUrl) || String(body.url || "");

      if (ov && ov.overrideUrl) {
        const p = await probeRawStreamEndpoint(ov.overrideUrl, "", 4500);
        status = p.ok ? "online" : "dead";
        reason = p.ok ? `OK Substitution (${p.reason})` : `Substitution hors ligne (${p.reason})`;
        playPreviewUrl = p.ok ? `/api/stream?u=${encodeURIComponent(p.finalUrl || ov.overrideUrl)}` : "";
      } else if (parseCustomIptvMediaId(chId)) {
        const mediaRes = await resolveCustomIptvMediaSources(chId);
        const firstSrc = mediaRes?.sources?.[0];
        status = firstSrc?.url ? "online" : "dead";
        reason = firstSrc?.url ? "OK (VOD Direct)" : "VOD indisponible";
        playPreviewUrl = firstSrc?.url || "";
      } else if (chId.startsWith("iptv:")) {
        const parts = chId.split(":");
        const srcId = parts[1] || "";
        const cKey = parts.slice(2).join(":");
        const r = await resolveCustomIptvChannel(srcId, cKey, { probeOnly: false });
        status = r?.ok ? "online" : "dead";
        reason = r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || "Flux IPTV hors ligne");
        playPreviewUrl = r?.url || "";
      } else if (String(body.source || "").toLowerCase() === "adult" || targetUrl.startsWith("movibox-live:")) {
        const rk = (targetUrl || chId).replace(/^movibox-live:/i, "");
        const r = await resolveMoviboxLiveChannel(rk);
        status = r?.url ? "online" : "dead";
        reason = r?.url ? `OK (${r.streamFormat || "video"})` : "Source +18 hors ligne";
        playPreviewUrl = r?.url || "";
      } else if (targetUrl.includes("vavoo") || targetUrl.includes("/live/play/")) {
        const vUrl = `https://vavoo.top/live/resolve?url=${encodeURIComponent(targetUrl)}`;
        const vr = await resolveVavooWithCache(vUrl, { isLive: true, bypassCache: true });
        if (vr.status >= 200 && vr.status < 300 && vr.data?.url) {
          const p = await probeRawStreamEndpoint(vr.data.url, vr.data.headers?.["User-Agent"] || "", 4000);
          status = p.ok ? "online" : "dead";
          reason = p.ok ? p.reason : `Vavoo résolu mais flux mort (${p.reason})`;
          playPreviewUrl = p.ok ? `/api/stream?u=${encodeURIComponent(p.finalUrl || vr.data.url)}` : "";
        } else {
          reason = `Résolution échouée (HTTP ${vr.status})`;
        }
      } else if (/^https?:\/\//i.test(targetUrl)) {
        const p = await probeRawStreamEndpoint(targetUrl, "", 4000);
        status = p.ok ? "online" : "dead";
        reason = p.reason;
        playPreviewUrl = p.ok ? `/api/stream?u=${encodeURIComponent(p.finalUrl || targetUrl)}` : "";
      } else {
        const r = await resolveEasyplayStream({
          xtreamId: body.xtreamId || chId.replace(/^xtream:/i, ""),
          name: body.name || "",
          group: body.group || "Live TV",
          allowFallback: false
        });
        status = r?.ok ? "online" : "dead";
        reason = r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || "Hors ligne");
        playPreviewUrl = r?.streamUrl || "";
      }
    } catch (err) {
      status = "dead";
      reason = String(err?.message || "Erreur test").slice(0, 80);
    }

    const latencyMs = Date.now() - started;
    if (chId) {
      await recordStreamProbeOutcome({ id: chId, name: body.name || chId, providerLabel: body.source || "" }, status === "online", reason).catch(() => {});
      const reportRaw = await readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] });
      const list = Array.isArray(reportRaw?.channels) ? [...reportRaw.channels] : [];
      const rec = {
        id: chId,
        name: String(body.name || chId),
        group: String(body.group || "Live TV"),
        source: String(body.source || "live"),
        url: String(body.url || ""),
        status,
        reason,
        latencyMs,
        checkedAt: Date.now()
      };
      const existingIdx = list.findIndex((x) => x && x.id === chId);
      if (existingIdx >= 0) list[existingIdx] = { ...list[existingIdx], ...rec };
      else list.unshift(rec);
      await writeJson(KEY_CHANNEL_HEALTH, {
        ...reportRaw,
        scannedAt: Date.now(),
        total: list.length,
        channels: list
      });
    }

    return Response.json({ ok: status === "online", id: chId, status, reason, latencyMs, playPreviewUrl }, { status: 200, headers: cors });
  }

  if (action === "channel_duplicates_test") {
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, 16) : [];
    if (rawItems.length === 0) {
      return Response.json({ ok: false, error: "Aucune chaîne à tester." }, { status: 400, headers: cors });
    }
    const [reportRaw, iptvSources] = await Promise.all([
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] }),
      listIptvSourcesRaw()
    ]);
    const list = Array.isArray(reportRaw?.channels) ? [...reportRaw.channels] : [];
    const results = [];

    // Probe sequentially to protect 1-connection IPTV lines from upstream temp-ban
    for (const item of rawItems) {
      const chId = String(item?.id || "").trim();
      if (!chId) continue;
      const started = Date.now();
      let status = "dead";
      let reason = "Flux hors ligne";
      let playPreviewUrl = "";
      try {
        if (chId.startsWith("iptv:")) {
          const parts = chId.split(":");
          const srcId = parts[1] || "";
          const cKey = parts.slice(2).join(":");
          const r = await resolveCustomIptvChannel(srcId, cKey, { probeOnly: false });
          status = r?.ok ? "online" : "dead";
          reason = r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || "Flux IPTV hors ligne");
          playPreviewUrl = r?.url || "";
        } else if (String(item.url || "").startsWith("movibox-live:")) {
          const rk = String(item.url).slice("movibox-live:".length);
          const r = await resolveMoviboxLiveChannel(rk);
          status = r?.url ? "online" : "dead";
          reason = r?.url ? `OK (${r.streamFormat || "video"})` : "Source +18 hors ligne";
          playPreviewUrl = r?.url || "";
        } else if (String(item.url || "").includes("vavoo") || String(item.url || "").includes("/live/play/")) {
          const vr = await resolveVavooWithCache(`https://vavoo.top/live/resolve?url=${encodeURIComponent(item.url)}`, { isLive: true, bypassCache: true });
          if (vr.status >= 200 && vr.status < 300 && vr.data?.url) {
            const p = await probeRawStreamEndpoint(vr.data.url, vr.data.headers?.["User-Agent"] || "", 3800);
            status = p.ok ? "online" : "dead";
            reason = p.ok ? p.reason : `Vavoo résolu mais flux mort (${p.reason})`;
            playPreviewUrl = p.ok ? `/api/stream?u=${encodeURIComponent(p.finalUrl || vr.data.url)}` : "";
          } else {
            reason = `Résolution échouée (HTTP ${vr.status})`;
          }
        } else if (/^https?:\/\/.+\.(m3u8|ts)/i.test(String(item.url || ""))) {
          const p = await probeRawStreamEndpoint(item.url, "", 3800);
          status = p.ok ? "online" : "dead";
          reason = p.reason;
          playPreviewUrl = p.ok ? `/api/stream?u=${encodeURIComponent(p.finalUrl || item.url)}` : "";
        } else {
          const r = await resolveEasyplayStream({
            xtreamId: chId.replace(/^xtream:/i, ""),
            name: item.name || "",
            group: item.group || "Live TV",
            allowFallback: false
          });
          status = r?.ok ? "online" : "dead";
          reason = r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || "Hors ligne");
          playPreviewUrl = r?.streamUrl || "";
        }
      } catch (err) {
        status = "dead";
        reason = String(err?.message || "Erreur test").slice(0, 70);
      }

      const latencyMs = Date.now() - started;
      const rec = {
        id: chId,
        name: String(item.name || chId),
        group: String(item.group || "Live TV"),
        source: String(item.providerId || "live"),
        url: String(item.url || ""),
        status,
        reason,
        latencyMs,
        checkedAt: Date.now()
      };
      const existingIdx = list.findIndex((x) => x && x.id === chId);
      if (existingIdx >= 0) list[existingIdx] = { ...list[existingIdx], ...rec };
      else list.unshift(rec);
      results.push({ ...rec, playPreviewUrl });
    }

    for (const src of iptvSources) {
      const prefix = `iptv:${src.id}:`;
      const srcScanned = list.filter((c) => String(c.id || "").startsWith(prefix));
      if (srcScanned.length > 0) {
        src.stats = {
          ...(src.stats || {}),
          onlineCount: srcScanned.filter((c) => c.status === "online").length,
          deadCount: srcScanned.filter((c) => c.status === "dead").length,
          lastScanAt: Date.now()
        };
      }
    }
    await Promise.all([
      saveIptvSourcesRaw(iptvSources),
      writeJson(KEY_CHANNEL_HEALTH, {
        ...reportRaw,
        scannedAt: Date.now(),
        total: list.length,
        channels: list
      })
    ]);
    return Response.json({ ok: true, results }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health_scan") {
    const rawSource = String(body.source || "easyplay").trim();
    const source = rawSource.toLowerCase();
    const offset = Math.max(0, Number(body.offset) || 0);
    const autoDeleteDead = Boolean(body.autoDeleteDead);
    const reset = Boolean(body.reset) || offset === 0;

    const [disabledMap, existingReport, iptvSources] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] }),
      listIptvSourcesRaw()
    ]);
    const dis = disabledMap && typeof disabledMap === "object" ? { ...disabledMap } : {};

    let catalogPool = [];
    let forceSingleConnection = false;

    if (source.startsWith("iptv:") || source === "custom_iptv" || source === "all") {
      const specificId = rawSource.startsWith("iptv:") ? rawSource.slice(5) : "";
      const targetSources = iptvSources.filter((s) =>
        specificId ? s.id === specificId : isIptvSourceActive(s)
      );
      for (const src of targetSources) {
        if ((Number(src.maxConnections) || 1) <= 1) forceSingleConnection = true;
        const chs = await getChannelsForIptvSource(src, { autoSyncIfEmpty: true }).catch(() => []);
        for (const ch of chs) {
          catalogPool.push({
            id: `iptv:${src.id}:${ch.key}`,
            name: ch.name,
            group: `${src.name} · ${ch.group || "Live"}`,
            url: ch.streamUrl,
            _srcKind: `iptv:${src.id}`,
            _iptvSourceId: src.id,
            _iptvChannelKey: ch.key
          });
        }
      }
    }

    if (source === "local" || source === "all") {
      for (const rel of [
        "kibangou-addon/catalog/live/canal_congo.json",
        "kibangou-addon/catalog/live/local_channels.json",
        "kibangou-addon/catalog/live/bein.json"
      ]) {
        try {
          const p = path.join(process.cwd(), rel);
          if (fs.existsSync(p)) {
            const d = JSON.parse(fs.readFileSync(p, "utf8"));
            for (const c of Array.isArray(d?.items) ? d.items : []) {
              if (c && c.id && c.url) {
                catalogPool.push({ ...c, _srcKind: "local" });
              }
            }
          }
        } catch {}
      }
    }

    if (source === "adult" || source === "all") {
      const adultList = await buildAdultLiveChannelsCatalog().catch(() => []);
      catalogPool.push(...(adultList || []).map((c) => ({ ...c, _srcKind: "adult" })));
    }
    if (source === "easyplay" || source === "all") {
      const easyList = await fetchEasyplayLiveCatalog("live").catch(() => []);
      catalogPool.push(...(easyList || []).map((c) => ({ ...c, _srcKind: "easyplay" })));
    }
    catalogPool = catalogPool.filter((c) => c && !dis[c.id]);

    const maxStepLimit = forceSingleConnection ? 10 : 25;
    const limit = Math.max(1, Math.min(maxStepLimit, Number(body.limit) || (forceSingleConnection ? 8 : 16)));
    const batchConcurrency = forceSingleConnection ? 1 : 4;
    const slice = catalogPool.slice(offset, offset + limit);
    const scannedResults = [];

    for (let i = 0; i < slice.length; i += batchConcurrency) {
      const group = slice.slice(i, i + batchConcurrency);
      const batchRes = await Promise.all(group.map(async (ch) => {
        const started = Date.now();
        try {
          if (ch._iptvSourceId && ch._iptvChannelKey) {
            const r = await resolveCustomIptvChannel(ch._iptvSourceId, ch._iptvChannelKey, { probeOnly: true });
            return {
              id: ch.id,
              name: ch.name,
              group: ch.group || "IPTV Direct",
              source: ch._srcKind,
              url: `https://kibangoutv.online/live/play/iptv-src:${ch._iptvSourceId}:${ch._iptvChannelKey}`,
              status: r?.ok ? "online" : "dead",
              reason: r?.ok ? (r.reason || `OK (${r.streamFormat || "hls"})`) : (r?.error || `HTTP ${r?.status || 502}`),
              latencyMs: r?.latencyMs || (Date.now() - started),
              checkedAt: Date.now()
            };
          }
          if (ch._srcKind === "local") {
            const rawU = String(ch.url || "");
            if (rawU.includes("vavoo") || rawU.includes("/live/play/")) {
              const vr = await resolveVavooWithCache(`https://vavoo.top/live/resolve?url=${encodeURIComponent(rawU)}`, { isLive: true });
              if (vr.status >= 200 && vr.status < 300 && vr.data?.url) {
                const p = await probeRawStreamEndpoint(vr.data.url, vr.data.headers?.["User-Agent"] || "", 3800);
                return {
                  id: ch.id,
                  name: ch.name,
                  group: ch.group || ch.category || "Bouquet Local",
                  source: "local",
                  url: rawU,
                  status: p.ok ? "online" : "dead",
                  reason: p.ok ? p.reason : p.reason || "Flux mort",
                  latencyMs: Date.now() - started,
                  checkedAt: Date.now()
                };
              }
              return {
                id: ch.id,
                name: ch.name,
                group: ch.group || ch.category || "Bouquet Local",
                source: "local",
                url: rawU,
                status: "dead",
                reason: `Résolution impossible (HTTP ${vr.status})`,
                latencyMs: Date.now() - started,
                checkedAt: Date.now()
              };
            }
            const p = await probeRawStreamEndpoint(rawU, "", 3800);
            return {
              id: ch.id,
              name: ch.name,
              group: ch.group || ch.category || "Chaînes Locales",
              source: "local",
              url: rawU,
              status: p.ok ? "online" : "dead",
              reason: p.reason,
              latencyMs: Date.now() - started,
              checkedAt: Date.now()
            };
          }
          if (ch._srcKind === "adult" && String(ch.url || "").startsWith("movibox-live:")) {
            const rk = String(ch.url).slice("movibox-live:".length);
            const r = await resolveMoviboxLiveChannel(rk);
            return {
              id: ch.id,
              name: ch.name,
              group: ch.group || "Chaînes TV +18",
              source: "adult",
              url: ch.url,
              status: r?.url ? "online" : "dead",
              reason: r?.url ? `OK (${r.streamFormat || "video"})` : "Aucune source vidéo valide",
              latencyMs: Date.now() - started,
              checkedAt: Date.now()
            };
          }
          const r = await resolveEasyplayStream({
            xtreamId: ch.xtreamId || String(ch.id || "").replace(/^xtream:/i, ""),
            name: ch.name,
            group: ch.group,
            allowFallback: false
          });
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: "easyplay",
            url: ch.url || "",
            status: r?.ok ? "online" : "dead",
            reason: r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || `HTTP ${r?.upstreamStatus || 503}`),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        } catch (err) {
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: ch._srcKind || "easyplay",
            url: ch.url || "",
            status: "dead",
            reason: String(err?.message || "Erreur réseau").slice(0, 80),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        }
      }));
      scannedResults.push(...batchRes);
    }

    let autoDeletedCount = 0;
    await recordBatchProbeOutcomes(scannedResults).catch(() => {});
    if (autoDeleteDead) {
      for (const r of scannedResults) {
        if (r.status === "dead" && !dis[r.id]) {
          dis[r.id] = { id: r.id, name: r.name || "", group: r.group || "", deletedAt: Date.now() };
          r.decision = "deleted";
          autoDeletedCount++;
        }
      }
      if (autoDeletedCount > 0) {
        await writeJson(KEY_DISABLED_CHANNELS, dis);
      }
    }

    const prevMap = new Map(
      (!reset && Array.isArray(existingReport?.channels) ? existingReport.channels : [])
        .filter((c) => !(reset && source !== "all" && c.source === rawSource))
        .map((c) => [c.id, c])
    );
    if (reset && source !== "all") {
      // Preserve health results from OTHER sources when resetting only a single source scan
      for (const old of Array.isArray(existingReport?.channels) ? existingReport.channels : []) {
        if (old && old.source !== rawSource && old.source !== source) {
          prevMap.set(old.id, old);
        }
      }
    }
    for (const r of scannedResults) {
      prevMap.set(r.id, r);
    }
    const mergedList = Array.from(prevMap.values());
    const onlineCount = mergedList.filter((c) => c.status === "online" && !dis[c.id]).length;
    const deadCount = mergedList.filter((c) => c.status === "dead" && !dis[c.id]).length;

    // Sync per-source health counters back onto IPTV source cards
    let iptvStatsUpdated = false;
    for (const src of iptvSources) {
      const prefix = `iptv:${src.id}:`;
      const srcScanned = mergedList.filter((c) => String(c.id || "").startsWith(prefix));
      if (srcScanned.length > 0) {
        src.stats = {
          ...(src.stats || {}),
          onlineCount: srcScanned.filter((c) => c.status === "online" && !dis[c.id]).length,
          deadCount: srcScanned.filter((c) => c.status === "dead" && !dis[c.id]).length,
          lastScanAt: Date.now()
        };
        iptvStatsUpdated = true;
      }
    }
    if (iptvStatsUpdated) {
      await saveIptvSourcesRaw(iptvSources);
    }

    const nextReport = {
      scannedAt: Date.now(),
      totalAvailable: catalogPool.length,
      total: mergedList.length,
      onlineCount,
      deadCount,
      channels: mergedList
    };
    await writeJson(KEY_CHANNEL_HEALTH, nextReport);
    clearCatalogResponseCache();
    return Response.json({
      ok: true,
      scannedCount: slice.length,
      autoDeletedCount,
      singleConnectionProtected: forceSingleConnection,
      nextOffset: offset + slice.length,
      totalAvailable: catalogPool.length,
      done: offset + slice.length >= catalogPool.length || slice.length === 0,
      report: nextReport
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health_action") {
    const mode = String(body.mode || "").toLowerCase();
    const chId = String(body.id || "").trim();
    const sourceFilter = String(body.sourceFilter || "").trim();
    const [disabledRaw, reportRaw] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] })
    ]);
    const dis = disabledRaw && typeof disabledRaw === "object" ? { ...disabledRaw } : {};
    const report = reportRaw && typeof reportRaw === "object" ? { ...reportRaw } : { channels: [] };
    const list = Array.isArray(report.channels) ? report.channels : [];

    if (mode === "delete_all_dead") {
      let deletedCount = 0;
      for (const ch of list) {
        if (sourceFilter && sourceFilter !== "all" && ch.source !== sourceFilter) continue;
        if (ch && ch.status === "dead" && !ch.kept && !dis[ch.id]) {
          dis[ch.id] = { id: ch.id, name: ch.name || "", group: ch.group || "", source: ch.source || "", deletedAt: Date.now() };
          ch.decision = "deleted";
          deletedCount++;
        }
      }
      await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
      clearCatalogResponseCache();
      return Response.json({ ok: true, deletedCount, disabledCount: Object.keys(dis).length }, { status: 200, headers: cors });
    }

    if (mode === "restore_all") {
      const restoredCount = Object.keys(dis).length;
      for (const ch of list) {
        if (ch) {
          delete ch.decision;
          delete ch.kept;
        }
      }
      await Promise.all([writeJson(KEY_DISABLED_CHANNELS, {}), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
      clearCatalogResponseCache();
      return Response.json({ ok: true, restoredCount }, { status: 200, headers: cors });
    }

    if (mode === "keep_best_clean_dups") {
      const keepId = String(body.keepId || "").trim();
      const dropIds = Array.isArray(body.dropIds) ? body.dropIds.map((x) => String(x || "").trim()).filter(Boolean) : [];
      const hardDelete = Boolean(body.hardDelete);
      if (keepId) {
        delete dis[keepId];
        for (const ch of list) {
          if (ch && ch.id === keepId) { ch.decision = "kept"; ch.kept = true; }
        }
      }
      let cleanedCount = 0;
      for (const did of dropIds) {
        if (did === keepId) continue;
        dis[did] = { id: did, name: "", group: "", deletedAt: Date.now() };
        for (const ch of list) {
          if (ch && ch.id === did) { ch.decision = "deleted"; ch.kept = false; }
        }
        cleanedCount++;
      }
      if (hardDelete && dropIds.length > 0) {
        await removeChannelsFromIptvCache(dropIds.filter((d) => d !== keepId));
      }
      await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
      clearCatalogResponseCache();
      return Response.json({ ok: true, keepId, cleanedCount, hardDelete }, { status: 200, headers: cors });
    }

    if (mode === "hard_delete") {
      const ids = Array.isArray(body.ids) ? body.ids.map((x) => String(x || "").trim()).filter(Boolean) : (chId ? [chId] : []);
      if (ids.length === 0) return Response.json({ error: "Identifiant chaîne requis." }, { status: 400, headers: cors });
      for (const idItem of ids) {
        dis[idItem] = { id: idItem, name: String(body.name || ""), group: String(body.group || ""), deletedAt: Date.now() };
      }
      const nextList = list.filter((ch) => !ch || !ids.includes(ch.id));
      const removedFromCache = await removeChannelsFromIptvCache(ids);
      await Promise.all([
        writeJson(KEY_DISABLED_CHANNELS, dis),
        writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: nextList })
      ]);
      clearCatalogResponseCache();
      return Response.json({ ok: true, mode, removedCount: ids.length, removedFromCache }, { status: 200, headers: cors });
    }

    if (!chId) return Response.json({ error: "Identifiant chaîne requis." }, { status: 400, headers: cors });
    if (mode === "delete") {
      dis[chId] = { id: chId, name: String(body.name || ""), group: String(body.group || ""), deletedAt: Date.now() };
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "deleted"; ch.kept = false; }
      }
    } else if (mode === "keep") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "kept"; ch.kept = true; }
      }
    } else if (mode === "restore") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { delete ch.decision; delete ch.kept; }
      }
    } else {
      return Response.json({ error: "Mode invalide (keep/delete/restore/delete_all_dead)." }, { status: 400, headers: cors });
    }

    await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
    clearCatalogResponseCache();
    return Response.json({ ok: true, id: chId, mode }, { status: 200, headers: cors });
  }

  if (action === "data_refresh") {
    const scope = ["all", "channels", "guide", "events"].includes(String(body.scope || "all")) ? String(body.scope || "all") : "all";
    const started = Date.now();
    const summary = { scope, syncedChannels: 0, mappedEpg: 0, eventsCount: 0, errors: [] };

    if (scope === "all" || scope === "channels") {
      const list = await listIptvSourcesRaw();
      for (const src of list) {
        if (!isIptvSourceActive(src)) continue;
        try {
          const res = await syncIptvSource(src);
          summary.syncedChannels += res.channels?.length || 0;
        } catch (err) {
          summary.errors.push(`${src.name}: ${err?.message || err}`);
        }
      }
      await saveIptvSourcesRaw(list);
      clearCatalogResponseCache();
    }
    if (scope === "all" || scope === "guide") {
      const epgRes = await reloadAllEpgCaches({ scope: "all" }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
      summary.mappedEpg = Number(epgRes?.mappedChannels || 0);
      if (epgRes?.error) summary.errors.push(epgRes.error);
    }
    if (scope === "all" || scope === "events") {
      const radar = await buildTrendingRadar({ forceRefresh: true }).catch(() => ({ items: [] }));
      summary.eventsCount = Array.isArray(radar?.items) ? radar.items.length : 0;
    }

    const durationMs = Date.now() - started;
    const stats = await recordDataRefreshTiming(durationMs);
    await appendAuditLog({ action: "admin_data_refresh", actor: actorLabel, target: scope, detail: `durationMs=${durationMs}`, severity: "info" });
    return Response.json({ ok: summary.errors.length === 0, durationMs, summary, stats }, { status: 200, headers: cors });
  }

  if (action === "epg_custom_save") {
    try {
      const customSources = await saveCustomEpgSource({
        id: body.id || "",
        name: body.name || "Guide XMLTV Personnalisé",
        url: body.url || "",
        enabled: body.enabled !== false
      });
      await appendAuditLog({ action: "admin_epg_custom_save", actor: actorLabel, target: body.name || body.url, severity: "info" });
      return Response.json({ ok: true, customSources, epgStatus: await getEpgStatusSummary() }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err?.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "epg_custom_delete") {
    const customSources = await deleteCustomEpgSource(body.id);
    await appendAuditLog({ action: "admin_epg_custom_delete", actor: actorLabel, target: String(body.id || ""), severity: "info" });
    return Response.json({ ok: true, customSources, epgStatus: await getEpgStatusSummary() }, { status: 200, headers: cors });
  }

  if (action === "channel_lineup_save") {
    try {
      const lineup = await saveLineupConfig(body);
      clearCatalogResponseCache();
      await appendAuditLog({ action: "admin_lineup_save", actor: actorLabel, target: `${lineup.entries.length} chaînes`, severity: "info" });
      return Response.json({ ok: true, lineup }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err?.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "channel_override_save") {
    try {
      const rawUrl = String(body.overrideUrl || "").trim();
      if (rawUrl) {
        const checked = await validatePublicUrlAsync(rawUrl).catch(() => null);
        if (!checked) {
          return Response.json({ error: "URL de substitution refusée par la protection anti-SSRF." }, { status: 400, headers: cors });
        }
      }
      const overrides = await saveChannelOverride({
        id: body.id,
        overrideUrl: rawUrl,
        customName: body.customName || "",
        customLogo: body.customLogo || ""
      });
      await appendAuditLog({ action: "admin_channel_override", actor: actorLabel, target: String(body.id || ""), detail: rawUrl ? "override set" : "override cleared", severity: "info" });
      return Response.json({ ok: true, overrides }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err?.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "quarantine_action") {
    const mode = String(body.mode || "wake").trim();
    const state = await wakeQuarantinedStream(mode === "wake_all" ? "all" : String(body.id || ""));
    await appendAuditLog({ action: "admin_quarantine_wake", actor: actorLabel, target: mode === "wake_all" ? "all" : String(body.id || ""), severity: "info" });
    return Response.json({ ok: true, quarantine: state }, { status: 200, headers: cors });
  }

  if (action === "ai_auto_heal_channels") {
    const healthRaw = (await storeGet(KEY_CHANNEL_HEALTH, { channels: [] })) || { channels: [] };
    const dis = (await storeGet(KEY_DISABLED_CHANNELS, {})) || {};
    let disabledCount = 0;
    for (const c of Array.isArray(healthRaw.channels) ? healthRaw.channels : []) {
      if (c && c.id && c.status === "dead" && !dis[c.id]) {
        dis[c.id] = { disabledAt: Date.now(), reason: "Auto-cicatrisation IA (flux mort)" };
        disabledCount++;
      }
    }
    if (disabledCount > 0) {
      await storeSet(KEY_DISABLED_CHANNELS, dis);
      clearCatalogResponseCache();
    }
    await appendAuditLog({
      action: "admin_ai_auto_heal",
      actor: actorLabel,
      target: `${disabledCount}ch`,
      detail: "Chaînes mortes isolées automatiquement",
      severity: "info"
    });
    return Response.json({ ok: true, disabledCount, totalDisabled: Object.keys(dis).length }, { status: 200, headers: cors });
  }

  if (action === "streaming_settings_save") {
    const settings = await saveStreamingSettings(body);
    await appendAuditLog({ action: "admin_streaming_settings", actor: actorLabel, target: "streaming", severity: "info" });
    return Response.json({ ok: true, settings }, { status: 200, headers: cors });
  }

  if (action === "system_maintenance") {
    const mode = String(body.mode || "").trim();
    if (mode === "reset_stats") {
      const qState = await clearQuarantineAndStats();
      await writeJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] });
      await appendAuditLog({ action: "admin_maintenance_reset_stats", actor: actorLabel, target: "stats", severity: "warn" });
      return Response.json({ ok: true, mode, quarantine: qState }, { status: 200, headers: cors });
    }
    if (mode === "purge_and_resync") {
      await clearQuarantineAndStats();
      await writeJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] });
      const list = await listIptvSourcesRaw();
      let synced = 0;
      for (const src of list) {
        if (!isIptvSourceActive(src)) continue;
        try {
          const r = await syncIptvSource(src);
          synced += r.channels?.length || 0;
        } catch {}
      }
      await saveIptvSourcesRaw(list);
      clearCatalogResponseCache();
      const epgRes = await reloadAllEpgCaches({ scope: "all" }).catch(() => ({ mappedChannels: 0 }));
      await appendAuditLog({ action: "admin_maintenance_purge_resync", actor: actorLabel, target: `${synced}ch`, severity: "warn" });
      return Response.json({ ok: true, mode, syncedChannels: synced, mappedEpg: epgRes.mappedChannels || 0 }, { status: 200, headers: cors });
    }
    return Response.json({ error: "Mode de maintenance inconnu." }, { status: 400, headers: cors });
  }

  if (action === "system_restore") {
    const backup = body.backup && typeof body.backup === "object" ? body.backup : null;
    if (!backup) return Response.json({ error: "Fichier de sauvegarde invalide." }, { status: 400, headers: cors });
    if (backup.lineup) await saveLineupConfig(backup.lineup);
    if (backup.streamingSettings) await saveStreamingSettings(backup.streamingSettings);
    if (backup.categories && typeof backup.categories === "object") {
      await storeSet("kibangou_categories_config", backup.categories);
    }
    if (backup.overrides && typeof backup.overrides === "object") {
      await storeSet("kibangou_channel_overrides", backup.overrides);
    }
    if (Array.isArray(backup.customEpgSources)) {
      await storeSet("kibangou_custom_epg_sources", backup.customEpgSources);
    }
    await appendAuditLog({ action: "admin_system_restore", actor: actorLabel, target: backup.version || "backup", severity: "critical" });
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}
