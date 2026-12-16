import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isProductionEnv } from "./_security.js";

const TMP_DIR = process.platform === "win32" ? os.tmpdir() : "/tmp";
const LOCAL_LOCKS = new Map();

export const KEY_USERS = "kibangou_users";
export const KEY_WALLETS = "kibangou_wallets";
export const KEY_TXNS = "kibangou_wallet_txns";
export const KEY_REFERRALS = "kibangou_referrals";
export const KEY_SUB_SHARES = "kibangou_sub_shares";
export const KEY_LEDGER = "kibangou_ledger";
export const KEY_BET_TICKETS = "kibangou_bet_tickets";
export const KEY_AMBASSADOR_PAYOUTS = "kibangou_ambassador_payouts";
export const KEY_SYNC = "kibangou_user_sync";
export const KEY_WATCHPARTIES = "kibangou_watchparties";
export const KEY_DYNAMIC_PLANS = "kibangou_dynamic_plans_v2";
export const KEY_ACTIVE_PROMO = "kibangou_active_promo";
export const KEY_MOVIBOX_DUBS = "kibangou_movibox_dubs";
export const KEY_AUDIT_LOGS = "kibangou_audit_logs";
export const MAX_SHARED_SLOTS = 3;
const MAX_TXNS = 500;
const MAX_AUDIT_LOGS = 300;

export const PLAN_FEATURES_CATALOG = Object.freeze([
  { id: "no_ads", label: "Zéro publicité" },
  { id: "hd_4k", label: "HD 1080p & 4K Ultra HD" },
  { id: "offline_download", label: "Téléchargement hors-ligne" },
  { id: "multi_profile", label: "Profils multiples & Enfant" },
  { id: "watch_party", label: "Watch-Party entre amis" },
  { id: "family_share", label: "Partage famille (3 proches)" },
  { id: "adult_pro", label: "Catalogue Adulte +18" }
]);

export const PLAN_DURATION_PRESETS = Object.freeze([
  { key: "1d", label: "1 jour", short: "1j", days: 1, discount: "" },
  { key: "3d", label: "3 jours", short: "3j", days: 3, discount: "" },
  { key: "7d", label: "1 semaine", short: "1 sem.", days: 7, discount: "" },
  { key: "14d", label: "2 semaines", short: "2 sem.", days: 14, discount: "" },
  { key: "1m", label: "1 mois", short: "1 mois", days: 30, discount: "" },
  { key: "3m", label: "3 mois", short: "3 mois", days: 90, discount: "-10%" },
  { key: "6m", label: "6 mois", short: "6 mois", days: 180, discount: "-17%" },
  { key: "1y", label: "12 mois", short: "12 mois", days: 365, discount: "-28%" },
  { key: "2y", label: "24 mois", short: "24 mois", days: 730, discount: "-36%" }
]);

const PRO_PRICES = Object.freeze({ "1d": 200, "3d": 300, "7d": 500, "14d": 700, "1m": 900, "3m": 2400, "6m": 4500, "1y": 7800, "2y": 13800 });
const VIP_PRICES = Object.freeze({ "1d": 300, "3d": 450, "7d": 800, "14d": 1000, "1m": 1600, "3m": 4300, "6m": 7900, "1y": 13900, "2y": 24500 });
const ADULT_PRICES = Object.freeze({ "1d": 200, "3d": 350, "7d": 500, "14d": 750, "1m": 1000, "3m": 2700, "6m": 5000, "1y": 8800, "2y": 15000 });

const builtDefaultPlans = {};
let _ord = 1;
for (const d of PLAN_DURATION_PRESETS) {
  builtDefaultPlans[`pro_${d.key}`] = {
    id: `pro_${d.key}`,
    type: "pro_vip",
    tier: "pro",
    durationKey: d.key,
    name: `Pro (${d.label})`,
    amount: PRO_PRICES[d.key].toFixed(2),
    currency: "XAF",
    days: d.days,
    maxScreens: 2,
    maxProfiles: 3,
    badge: d.key === "1m" ? "Populaire" : d.discount,
    active: true,
    order: _ord++,
    features: ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party"]
  };
}
for (const d of PLAN_DURATION_PRESETS) {
  builtDefaultPlans[`vip_${d.key}`] = {
    id: `vip_${d.key}`,
    type: "no_ads_vip",
    tier: "vip",
    durationKey: d.key,
    name: `VIP (${d.label})`,
    amount: VIP_PRICES[d.key].toFixed(2),
    currency: "XAF",
    days: d.days,
    maxScreens: 4,
    maxProfiles: 5,
    badge: d.key === "1m" ? "Recommandé" : (d.key === "1y" ? "Meilleure offre" : d.discount),
    active: true,
    order: _ord++,
    features: ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party", "family_share", "visual_search"]
  };
}
for (const d of PLAN_DURATION_PRESETS) {
  builtDefaultPlans[`adult_${d.key}`] = {
    id: `adult_${d.key}`,
    type: "adult_vip",
    tier: "adult_vip",
    durationKey: d.key,
    name: `Adulte +18 (${d.label})`,
    amount: ADULT_PRICES[d.key].toFixed(2),
    currency: "XAF",
    days: d.days,
    maxScreens: 2,
    maxProfiles: 1,
    badge: d.discount,
    active: true,
    order: _ord++,
    features: ["no_ads", "hd_4k", "adult_pro"]
  };
}

export const DEFAULT_SUBSCRIPTION_PLANS = Object.freeze(builtDefaultPlans);

export const LEGACY_PLAN_ID_MAP = Object.freeze({
  no_ads_1d: "pro_1d",
  no_ads_3d: "pro_3d",
  no_ads_7d: "pro_7d",
  no_ads_14d: "pro_14d",
  no_ads_1m: "vip_1m",
  no_ads_3m: "vip_3m",
  no_ads_6m: "vip_6m",
  no_ads_1y: "vip_1y"
});

export function resolvePlanById(plansMap, rawId) {
  const id = String(rawId || "").trim();
  const map = plansMap || DEFAULT_SUBSCRIPTION_PLANS;
  if (map[id]) return map[id];
  const aliased = LEGACY_PLAN_ID_MAP[id];
  if (aliased && map[aliased]) return map[aliased];
  return map.vip_1m || map.pro_7d || Object.values(map)[0] || null;
}

export async function getDynamicPlansMap() {
  const stored = await storeGet(KEY_DYNAMIC_PLANS, null);
  if (stored && typeof stored === "object" && Object.keys(stored).length > 0) {
    const out = {};
    for (const [k, p] of Object.entries(stored)) {
      if (!p || typeof p !== "object") continue;
      const resolvedType = p.type === "adult_vip"
        ? "adult_vip"
        : (p.type === "pro_vip" || p.tier === "pro" || String(p.id || k).startsWith("pro_") ? "pro_vip" : "no_ads_vip");
      out[k] = {
        ...p,
        id: String(p.id || k),
        type: resolvedType,
        tier: resolvedType === "adult_vip" ? "adult_vip" : (resolvedType === "pro_vip" ? "pro" : "vip"),
        durationKey: String(p.durationKey || DEFAULT_SUBSCRIPTION_PLANS[k]?.durationKey || ""),
        name: String(p.name || k),
        amount: Number(p.amount || 0).toFixed(2),
        currency: String(p.currency || "XAF"),
        days: Math.max(1, Number(p.days) || 1),
        maxScreens: Math.max(1, Math.min(10, Number(p.maxScreens) || (resolvedType === "no_ads_vip" ? 4 : 2))),
        maxProfiles: Math.max(1, Math.min(5, Number(p.maxProfiles) || (resolvedType === "no_ads_vip" ? 5 : (resolvedType === "pro_vip" ? 3 : 1)))),
        badge: String(p.badge || ""),
        active: p.active !== false,
        order: Number(p.order) || 99,
        features: Array.isArray(p.features) ? p.features : []
      };
    }
    return out;
  }
  return { ...DEFAULT_SUBSCRIPTION_PLANS };
}

export async function getDynamicPlansList(includeInactive = false) {
  const map = await getDynamicPlansMap();
  return Object.values(map)
    .filter((p) => includeInactive || p.active !== false)
    .sort((a, b) => (a.order || 99) - (b.order || 99));
}

export async function getActivePromoConfig() {
  const raw = await storeGet(KEY_ACTIVE_PROMO, null);
  const now = Date.now();
  const resolveId = (rId) => {
    const clean = String(rId || "").trim();
    if (!clean) return "pro_7d";
    return LEGACY_PLAN_ID_MAP[clean] || clean;
  };
  const base = raw && typeof raw === "object"
    ? {
        active: Boolean(raw.active),
        planId: resolveId(raw.planId || "pro_7d"),
        promoDurationDays: Math.max(1, Number(raw.promoDurationDays) || 7),
        label: String(raw.label || "Offre Bienvenue Pro Gratuite"),
        startsAt: Number(raw.startsAt) || 0,
        endsAt: Number(raw.endsAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0
      }
    : {
        active: false,
        planId: "pro_7d",
        promoDurationDays: 7,
        label: "Offre Bienvenue Pro Gratuite",
        startsAt: 0,
        endsAt: 0,
        updatedAt: 0
      };
  const inWindow = (!base.startsAt || now >= base.startsAt) && (!base.endsAt || now <= base.endsAt);
  return { ...base, isLiveNow: Boolean(base.active && inWindow) };
}

export const REFERRAL_REWARDS_CONFIG = Object.freeze({
  signup: Object.freeze({
    coins: 100,
    fcfa: 0,
    adFreeHours: 24,
    label: "Par inscription via lien"
  }),
  proUpgrades: Object.freeze({
    vip_short: Object.freeze({ coins: 150, fcfa: 50, label: "Pass Sans-Pubs (1-7j)" }),
    vip_monthly: Object.freeze({ coins: 500, fcfa: 250, label: "VIP Sans-Pubs / Pro (1 mois+)" }),
    adult_vip: Object.freeze({ coins: 300, fcfa: 200, label: "VIP Adulte +18" }),
    vip_annual: Object.freeze({ coins: 1500, fcfa: 1000, label: "Pro / VIP Annuel (6 mois+)" })
  })
});

function getRedisCreds() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/+$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  return url && token ? { url, token } : null;
}

function getSupabaseCreds() {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "";
  return url && key ? { url, key } : null;
}

export function isSupabaseConfigured() {
  return Boolean(getSupabaseCreds());
}

export function isPersistentStoreConfigured() {
  return Boolean(getSupabaseCreds() || getRedisCreds());
}

const SB_MAP_TABLES = Object.freeze({
  [KEY_USERS]: { table: "kib_users", pk: "email" },
  [KEY_WALLETS]: { table: "kib_wallets", pk: "email" },
  [KEY_SYNC]: { table: "kib_user_sync", pk: "email" },
  [KEY_REFERRALS]: { table: "kib_referrals", pk: "sponsor_email" },
  [KEY_SUB_SHARES]: { table: "kib_sub_shares", pk: "owner_email" },
  [KEY_AMBASSADOR_PAYOUTS]: { table: "kib_ambassador_payouts", pk: "email" }
});

async function sbRest(creds, pathAndQuery, init = {}) {
  const res = await fetch(`${creds.url}/rest/v1/${pathAndQuery}`, {
    method: init.method || "GET",
    headers: {
      apikey: creds.key,
      Authorization: `Bearer ${creds.key}`,
      "Content-Type": "application/json",
      ...(init.headers || {})
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store"
  });
  return res;
}

async function redisGetDirect(key) {
  const creds = getRedisCreds();
  if (!creds) return { found: false, value: null };
  try {
    const res = await fetch(`${creds.url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${creds.token}` },
      cache: "no-store"
    });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.result === "string") {
        return { found: true, value: JSON.parse(data.result) };
      }
    }
  } catch {}
  return { found: false, value: null };
}

async function sbWriteCollection(creds, key, value, ttlSec = 0) {
  const mapSpec = SB_MAP_TABLES[key];
  if (mapSpec && value && typeof value === "object" && !Array.isArray(value)) {
    const nowIso = new Date().toISOString();
    const rows = Object.entries(value)
      .filter(([k]) => Boolean(k))
      .map(([k, v]) => {
        const cleanPk = String(k).trim().toLowerCase();
        const row = { [mapSpec.pk]: cleanPk, data: v, updated_at: nowIso };
        if (key === KEY_USERS) {
          row.referral_code = v?.referralCode || makeReferralCodeForEmail(cleanPk);
        }
        return row;
      });
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const res = await sbRest(creds, `${mapSpec.table}?on_conflict=${mapSpec.pk}`, {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: chunk
      });
      if (!res.ok) return { ok: false, status: res.status };
    }
    return { ok: true, status: 200 };
  }

  if (key === KEY_TXNS && Array.isArray(value)) {
    const rows = value
      .filter((t) => t && t.id)
      .map((t) => ({
        id: String(t.id),
        email: String(t.email || "").trim().toLowerCase(),
        ref: t.ref ? String(t.ref) : null,
        ts: Number(t.ts || t.date || Date.now()),
        data: t
      }));
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const res = await sbRest(creds, "kib_wallet_txns?on_conflict=id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: chunk
      });
      if (!res.ok) return { ok: false, status: res.status };
    }
    return { ok: true, status: 200 };
  }

  const expiresAt = ttlSec > 0 ? new Date(Date.now() + ttlSec * 1000).toISOString() : null;
  const res = await sbRest(creds, "kib_kv_store?on_conflict=key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: [{ key, value, expires_at: expiresAt, updated_at: new Date().toISOString() }]
  });
  return { ok: res.ok, status: res.status };
}

async function sbReadCollection(creds, key) {
  const mapSpec = SB_MAP_TABLES[key];
  if (mapSpec) {
    const res = await sbRest(creds, `${mapSpec.table}?select=${mapSpec.pk},data&limit=5000`);
    if (!res.ok) return { ok: false, empty: true, value: null };
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return { ok: true, empty: true, value: {} };
    const out = {};
    for (const r of rows) {
      if (r && r[mapSpec.pk]) out[r[mapSpec.pk]] = r.data;
    }
    return { ok: true, empty: false, value: out };
  }

  if (key === KEY_TXNS) {
    const res = await sbRest(creds, `kib_wallet_txns?select=data&order=ts.desc&limit=${MAX_TXNS}`);
    if (!res.ok) return { ok: false, empty: true, value: null };
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return { ok: true, empty: true, value: [] };
    return { ok: true, empty: false, value: rows.map((r) => r.data).filter(Boolean) };
  }

  const res = await sbRest(creds, `kib_kv_store?key=eq.${encodeURIComponent(key)}&select=value,expires_at&limit=1`);
  if (!res.ok) return { ok: false, empty: true, value: null };
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) return { ok: true, empty: true, value: null };
  const row = rows[0];
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: true, empty: true, value: null };
  }
  return { ok: true, empty: false, value: row.value };
}

export async function withEntityLock(lockKey, fn, ttlMs = 8000) {
  const cleanKey = `lock:${String(lockKey || "global").toLowerCase().replace(/[^a-z0-9:_-]/g, "_")}`;
  const prev = LOCAL_LOCKS.get(cleanKey) || Promise.resolve();
  let releaseLocal;
  const current = new Promise((r) => { releaseLocal = r; });
  LOCAL_LOCKS.set(cleanKey, prev.catch(() => {}).then(() => current));
  await prev.catch(() => {});

  const creds = getRedisCreds();
  const lockToken = crypto.randomBytes(8).toString("hex");
  let acquiredRedis = false;
  if (creds) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(creds.url, {
          method: "POST",
          headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(["SET", cleanKey, lockToken, "PX", String(ttlMs), "NX"]),
          signal: AbortSignal.timeout(1200)
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.result === "OK") {
            acquiredRedis = true;
            break;
          }
        }
      } catch {
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  try {
    return await fn();
  } finally {
    if (acquiredRedis && creds) {
      try {
        await fetch(creds.url, {
          method: "POST",
          headers: { Authorization: `Bearer ${creds.token}`, "Content-Type": "application/json" },
          body: JSON.stringify(["EVAL", "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", "1", cleanKey, lockToken]),
          signal: AbortSignal.timeout(800)
        });
      } catch {}
    }
    releaseLocal();
    if (LOCAL_LOCKS.get(cleanKey) === current) LOCAL_LOCKS.delete(cleanKey);
  }
}

export async function getStorageHealthStatus() {
  const sb = getSupabaseCreds();
  const redis = getRedisCreds();
  let sbOk = false;
  let redisOk = false;
  if (sb) {
    try {
      const r = await sbRest(sb, "kib_kv_store?select=key&limit=1");
      sbOk = r.ok;
    } catch {}
  }
  if (redis) {
    try {
      const r = await fetch(`${redis.url}/ping`, { headers: { Authorization: `Bearer ${redis.token}` }, signal: AbortSignal.timeout(1500) });
      redisOk = r.ok;
    } catch {}
  }
  return {
    supabaseConfigured: Boolean(sb),
    supabaseHealthy: sbOk,
    redisConfigured: Boolean(redis),
    redisHealthy: redisOk,
    persistent: Boolean(sbOk || redisOk)
  };
}

export async function storeGet(key, fallback = null, { strict = false } = {}) {
  const sb = getSupabaseCreds();
  let sbErrored = false;
  if (sb) {
    try {
      const sbRes = await sbReadCollection(sb, key);
      if (sbRes.ok && !sbRes.empty && sbRes.value !== null && sbRes.value !== undefined) {
        return sbRes.value;
      }
      if (sbRes.ok && sbRes.empty) {
        const legacy = await redisGetDirect(key);
        if (legacy.found && legacy.value !== null && legacy.value !== undefined) {
          await sbWriteCollection(sb, key, legacy.value).catch(() => {});
          return legacy.value;
        }
        return fallback;
      }
      sbErrored = true;
    } catch (err) {
      sbErrored = true;
      console.error(`[KibangouStore] Supabase read failed (${key}):`, err?.message || err);
    }
  }

  const legacy = await redisGetDirect(key);
  if (legacy.found) return legacy.value;

  if (strict && isProductionEnv() && isPersistentStoreConfigured() && sbErrored) {
    throw new Error(`Stockage persistant temporairement indisponible (${key}).`);
  }

  if (!isProductionEnv() || !isPersistentStoreConfigured()) {
    try {
      const file = path.join(TMP_DIR, `${key.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
      if (fs.existsSync(file)) {
        return JSON.parse(fs.readFileSync(file, "utf-8"));
      }
    } catch {}
  }
  return fallback;
}

export async function storeSet(key, value, ttlSec = 0) {
  const serialized = JSON.stringify(value);
  const sb = getSupabaseCreds();
  let sbOk = false;
  let sbStatus = 0;
  if (sb) {
    try {
      const r = await sbWriteCollection(sb, key, value, ttlSec);
      sbOk = r.ok;
      sbStatus = r.status;
      if (!sbOk) {
        console.error(`[KibangouStore] Supabase write HTTP ${sbStatus} (${key})`);
      }
    } catch (err) {
      console.error(`[KibangouStore] Supabase write exception (${key}):`, err?.message || err);
    }
  }

  const creds = getRedisCreds();
  let redisOk = false;
  let redisStatus = 0;
  if (creds && (!sb || !sbOk)) {
    try {
      const cmd = ttlSec > 0
        ? ["SET", key, serialized, "EX", String(ttlSec)]
        : ["SET", key, serialized];
      const res = await fetch(creds.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(cmd),
        cache: "no-store"
      });
      redisStatus = res.status;
      redisOk = res.ok;
      if (!redisOk) {
        console.error(`[KibangouStore] Redis write HTTP ${redisStatus} (${key})`);
      }
    } catch (err) {
      console.error(`[KibangouStore] Redis write exception (${key}):`, err?.message || err);
    }
  }

  if (!isProductionEnv() || !isPersistentStoreConfigured()) {
    try {
      const file = path.join(TMP_DIR, `${key.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
      fs.writeFileSync(file, serialized, "utf-8");
    } catch {}
  }
  const durableOk = sbOk || redisOk;
  if (isProductionEnv() && isPersistentStoreConfigured() && !durableOk) {
    console.error(`[KibangouStore] CRITICAL: Durable persistence failed for key=${key}`);
  }
  return { ok: durableOk, supabaseOk: sbOk, supabaseStatus: sbStatus, redisOk, redisStatus };
}

export async function getUserByEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean) return null;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, `kib_users?email=eq.${encodeURIComponent(clean)}&select=data&limit=1`);
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0]?.data) return rows[0].data;
      }
    } catch {}
  }
  const users = (await storeGet(KEY_USERS, {})) || {};
  return users[clean] || null;
}

export async function saveUserByEmail(email, userRec) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || !userRec) return false;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, "kib_users?on_conflict=email", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: [{
          email: clean,
          referral_code: userRec.referralCode || makeReferralCodeForEmail(clean),
          data: userRec,
          updated_at: new Date().toISOString()
        }]
      });
      if (res.ok) return true;
    } catch {}
  }
  const users = (await storeGet(KEY_USERS, {})) || {};
  users[clean] = userRec;
  await storeSet(KEY_USERS, users);
  return true;
}

export async function getSyncByEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  const empty = { resumeByProfile: {}, favoritesByProfile: {}, prefs: {}, introMarkers: {}, updatedAt: 0 };
  if (!clean) return empty;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, `kib_user_sync?email=eq.${encodeURIComponent(clean)}&select=data&limit=1`);
      if (res.ok) {
        const rows = await res.json();
        if (Array.isArray(rows) && rows[0]?.data) return rows[0].data;
      }
    } catch {}
  }
  const syncMap = (await storeGet(KEY_SYNC, {})) || {};
  return syncMap[clean] || empty;
}

export async function saveSyncByEmail(email, syncRec) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || !syncRec) return false;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, "kib_user_sync?on_conflict=email", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: [{ email: clean, data: syncRec, updated_at: new Date().toISOString() }]
      });
      if (res.ok) return true;
    } catch {}
  }
  const syncMap = (await storeGet(KEY_SYNC, {})) || {};
  syncMap[clean] = syncRec;
  await storeSet(KEY_SYNC, syncMap);
  return true;
}

export function makeReferralCodeForEmail(email) {
  return "KIB-" + crypto.createHash("sha256").update(String(email || "").toLowerCase()).digest("hex").slice(0, 6).toUpperCase();
}

export function maskEmail(email) {
  const s = String(email || "").trim().toLowerCase();
  const at = s.indexOf("@");
  if (at <= 0) return "***";
  const local = s.slice(0, at);
  const domain = s.slice(at);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***${domain}`;
}

export function resolveReferralUpgradeTier(planId, planType, days, amountFcfa) {
  const d = Number(days) || 0;
  const amt = Number(amountFcfa) || 0;
  const pid = String(planId || "").toLowerCase();
  const pt = String(planType || "").toLowerCase();

  if (pt === "adult_vip" || pid.includes("adult")) {
    return { key: "adult_vip", ...REFERRAL_REWARDS_CONFIG.proUpgrades.adult_vip };
  }
  if (d >= 180 || amt >= 5000 || pid.includes("6m") || pid.includes("1y")) {
    return { key: "vip_annual", ...REFERRAL_REWARDS_CONFIG.proUpgrades.vip_annual };
  }
  if (d >= 30 || amt >= 1000 || pid.includes("1m") || pid.includes("3m") || pid === "both" || pid === "pro") {
    return { key: "vip_monthly", ...REFERRAL_REWARDS_CONFIG.proUpgrades.vip_monthly };
  }
  return { key: "vip_short", ...REFERRAL_REWARDS_CONFIG.proUpgrades.vip_short };
}

export async function creditWalletCoinsIdempotent(email, amount, note, type, ref) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanAmount = Math.round(Number(amount) || 0);
  if (!cleanEmail || cleanAmount <= 0) return false;

  const now = Date.now();
  const txId = `tx_${now}_${crypto.randomBytes(4).toString("hex")}`;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, "rpc/kib_credit_coins_idempotent", {
        method: "POST",
        body: {
          p_id: txId,
          p_email: cleanEmail,
          p_amount: cleanAmount,
          p_type: String(type || "reward"),
          p_note: String(note || ""),
          p_ref: ref ? String(ref) : null,
          p_ts: now
        }
      });
      if (res.ok) {
        const result = await res.json();
        return Boolean(result);
      }
    } catch {}
  }

  return await withEntityLock(`wallet:${cleanEmail}`, async () => {
    const txns = (await storeGet(KEY_TXNS, [], { strict: true })) || [];
    if (ref && Array.isArray(txns) && txns.some((t) => t && t.ref === ref)) {
      return false;
    }

    const wallets = (await storeGet(KEY_WALLETS, {}, { strict: true })) || {};
    const wallet = wallets[cleanEmail] || {
      coins: 0,
      earned: 0,
      spent: 0,
      viewingMinutes: 0,
      dailyAdsWatched: 0,
      dailyAdsDate: ""
    };
    wallet.coins = Math.max(0, Number(wallet.coins || 0) + cleanAmount);
    wallet.earned = Math.max(0, Number(wallet.earned || 0) + cleanAmount);
    wallets[cleanEmail] = wallet;
    await storeSet(KEY_WALLETS, wallets);

    const list = Array.isArray(txns) ? txns : [];
    list.unshift({
      id: txId,
      email: cleanEmail,
      type,
      coins: +cleanAmount,
      amount: +cleanAmount,
      note,
      description: note,
      ref,
      ts: now,
      date: now
    });
    await storeSet(KEY_TXNS, list.slice(0, MAX_TXNS));
    return true;
  });
}

export async function debitWalletCoinsIdempotent(email, amount, note, type = "spend", ref = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanAmount = Math.round(Number(amount) || 0);
  if (!cleanEmail || cleanAmount <= 0) {
    return { ok: false, error: "Montant invalide." };
  }

  const now = Date.now();
  const txId = `dbt_${now}_${crypto.randomBytes(4).toString("hex")}`;
  const sb = getSupabaseCreds();
  if (sb) {
    try {
      const res = await sbRest(sb, "rpc/kib_debit_coins_idempotent", {
        method: "POST",
        body: {
          p_id: txId,
          p_email: cleanEmail,
          p_amount: cleanAmount,
          p_type: String(type || "spend"),
          p_note: String(note || ""),
          p_ref: ref ? String(ref) : null,
          p_ts: now
        }
      });
      if (res.ok) {
        const result = await res.json();
        if (result && typeof result === "object" && result.ok === true) {
          return { ok: true, newBalance: Number(result.new_balance ?? result.newBalance ?? 0) };
        }
        if (result && typeof result === "object" && result.ok === false) {
          return { ok: false, duplicate: Boolean(result.duplicate), newBalance: Number(result.new_balance ?? 0), error: result.error || "Solde insuffisant." };
        }
      }
    } catch {}
  }

  return await withEntityLock(`wallet:${cleanEmail}`, async () => {
    const txns = (await storeGet(KEY_TXNS, [], { strict: true })) || [];
    if (ref && Array.isArray(txns) && txns.some((t) => t && t.ref === ref)) {
      const wMap = (await storeGet(KEY_WALLETS, {}, { strict: true })) || {};
      return { ok: false, duplicate: true, newBalance: Number(wMap[cleanEmail]?.coins || 0), error: "Opération déjà exécutée." };
    }

    const wallets = (await storeGet(KEY_WALLETS, {}, { strict: true })) || {};
    const wallet = wallets[cleanEmail] || {
      coins: 0,
      earned: 0,
      spent: 0,
      viewingMinutes: 0,
      dailyAdsWatched: 0,
      dailyAdsDate: ""
    };
    const curCoins = Math.max(0, Number(wallet.coins || 0));
    if (curCoins < cleanAmount) {
      return { ok: false, newBalance: curCoins, error: `Solde insuffisant (${curCoins} coins disponibles).` };
    }

    wallet.coins = curCoins - cleanAmount;
    wallet.spent = Math.max(0, Number(wallet.spent || 0) + cleanAmount);
    wallets[cleanEmail] = wallet;
    await storeSet(KEY_WALLETS, wallets);

    const list = Array.isArray(txns) ? txns : [];
    list.unshift({
      id: txId,
      email: cleanEmail,
      type,
      coins: -cleanAmount,
      amount: -cleanAmount,
      note,
      description: note,
      ref,
      ts: now,
      date: now
    });
    await storeSet(KEY_TXNS, list.slice(0, MAX_TXNS));
    return { ok: true, newBalance: wallet.coins, wallet };
  });
}

export async function appendAuditLog({ action, actor = "system", target = "", detail = "", severity = "info" } = {}) {
  const entry = {
    id: `aud_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    action: String(action || "unknown").slice(0, 80),
    actor: String(actor || "system").slice(0, 120),
    target: String(target || "").slice(0, 120),
    detail: String(detail || "").slice(0, 240),
    severity: ["info", "warn", "critical"].includes(severity) ? severity : "info",
    ts: Date.now()
  };
  try {
    const existing = (await storeGet(KEY_AUDIT_LOGS, [])) || [];
    const list = Array.isArray(existing) ? existing : [];
    list.unshift(entry);
    await storeSet(KEY_AUDIT_LOGS, list.slice(0, MAX_AUDIT_LOGS));
  } catch {}
  return entry;
}

export async function getAuditLogs(limit = 60) {
  const existing = (await storeGet(KEY_AUDIT_LOGS, [])) || [];
  return (Array.isArray(existing) ? existing : []).slice(0, Math.max(1, Math.min(200, Number(limit) || 60)));
}

export async function recordReferralSignup({ sponsorEmail, newEmail, newName }) {
  const sponsor = String(sponsorEmail || "").trim().toLowerCase();
  const invitee = String(newEmail || "").trim().toLowerCase();
  if (!sponsor || !invitee || sponsor === invitee) return { recorded: false };

  const refMap = (await storeGet(KEY_REFERRALS, {})) || {};
  const rec = refMap[sponsor] || { signups: [], upgrades: [] };
  if (!Array.isArray(rec.signups)) rec.signups = [];
  if (!Array.isArray(rec.upgrades)) rec.upgrades = [];

  const already = rec.signups.some((s) => s && s.email === invitee);
  if (!already) {
    const coins = REFERRAL_REWARDS_CONFIG.signup.coins;
    const fcfa = REFERRAL_REWARDS_CONFIG.signup.fcfa;
    rec.signups.unshift({
      email: invitee,
      name: String(newName || invitee.split("@")[0]).slice(0, 40),
      coinsEarned: coins,
      fcfaEarned: fcfa,
      ts: Date.now()
    });
    refMap[sponsor] = rec;
    await storeSet(KEY_REFERRALS, refMap);
    await creditWalletCoinsIdempotent(
      sponsor,
      coins,
      `Parrainage : inscription de ${newName || invitee.split("@")[0]}`,
      "referral_signup",
      `ref_signup_${sponsor}_${invitee}`
    );
  }
  return { recorded: !already };
}

export async function recordReferralUpgrade({ buyerEmail, planId, planType, days, amountFcfa, paymentId }) {
  const buyer = String(buyerEmail || "").trim().toLowerCase();
  if (!buyer || !paymentId) return { recorded: false };

  const users = (await storeGet(KEY_USERS, {})) || {};
  const buyerRec = users[buyer];
  const sponsor = String(buyerRec?.referredBy || "").trim().toLowerCase();
  if (!sponsor || sponsor === buyer) return { recorded: false };

  const refMap = (await storeGet(KEY_REFERRALS, {})) || {};
  const rec = refMap[sponsor] || { signups: [], upgrades: [] };
  if (!Array.isArray(rec.signups)) rec.signups = [];
  if (!Array.isArray(rec.upgrades)) rec.upgrades = [];

  const cleanPaymentId = String(paymentId).trim();
  if (rec.upgrades.some((u) => u && u.paymentId === cleanPaymentId)) {
    return { recorded: false, duplicate: true };
  }

  const tier = resolveReferralUpgradeTier(planId, planType, days, amountFcfa);
  rec.upgrades.unshift({
    paymentId: cleanPaymentId,
    email: buyer,
    name: String(buyerRec?.name || buyer.split("@")[0]).slice(0, 40),
    planId: String(planId || tier.key),
    tierKey: tier.key,
    planLabel: tier.label,
    days: Number(days) || 30,
    amountPaidFcfa: Number(amountFcfa) || 0,
    coinsEarned: tier.coins,
    fcfaEarned: tier.fcfa,
    ts: Date.now()
  });

  if (!rec.signups.some((s) => s && s.email === buyer)) {
    rec.signups.unshift({
      email: buyer,
      name: String(buyerRec?.name || buyer.split("@")[0]).slice(0, 40),
      coinsEarned: REFERRAL_REWARDS_CONFIG.signup.coins,
      fcfaEarned: REFERRAL_REWARDS_CONFIG.signup.fcfa,
      ts: buyerRec?.createdAt || Date.now()
    });
  }

  refMap[sponsor] = rec;
  await storeSet(KEY_REFERRALS, refMap);

  await creditWalletCoinsIdempotent(
    sponsor,
    tier.coins,
    `Parrainage Pro/VIP (${tier.label}) : ${buyerRec?.name || buyer.split("@")[0]}`,
    "referral_pro_upgrade",
    `ref_upg_${sponsor}_${cleanPaymentId}`
  );

  return { recorded: true, sponsor, tier };
}

export async function getReferralStatsForUser(email, origin = "https://kibangoutv.online") {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const users = (await storeGet(KEY_USERS, {})) || {};
  const uRec = users[cleanEmail] || {};
  const referralCode = uRec.referralCode || makeReferralCodeForEmail(cleanEmail);
  const cleanOrigin = String(origin || "https://kibangoutv.online").replace(/\/+$/, "");
  const referralLink = `${cleanOrigin}/?ref=${encodeURIComponent(referralCode)}`;

  const refMap = (await storeGet(KEY_REFERRALS, {})) || {};
  const rec = refMap[cleanEmail] || { signups: [], upgrades: [] };
  const storedSignups = Array.isArray(rec.signups) ? rec.signups : [];
  const storedUpgrades = Array.isArray(rec.upgrades) ? rec.upgrades : [];
  const ledger = (await storeGet(KEY_LEDGER, [])) || [];

  const signupMap = new Map();
  for (const s of storedSignups) {
    if (s?.email) {
      signupMap.set(s.email.toLowerCase(), {
        email: s.email.toLowerCase(),
        name: s.name || s.email.split("@")[0],
        joinedAt: s.ts || Date.now(),
        coinsEarned: Number(s.coinsEarned ?? REFERRAL_REWARDS_CONFIG.signup.coins),
        fcfaEarned: Number(s.fcfaEarned ?? REFERRAL_REWARDS_CONFIG.signup.fcfa)
      });
    }
  }

  for (const u of Object.values(users)) {
    if (!u || !u.email) continue;
    if (String(u.referredBy || "").toLowerCase() === cleanEmail) {
      const ue = u.email.toLowerCase();
      if (!signupMap.has(ue)) {
        signupMap.set(ue, {
          email: ue,
          name: u.name || ue.split("@")[0],
          joinedAt: u.createdAt || Date.now(),
          coinsEarned: REFERRAL_REWARDS_CONFIG.signup.coins,
          fcfaEarned: REFERRAL_REWARDS_CONFIG.signup.fcfa
        });
      }
    }
  }

  const upgradesByInvitee = new Map();
  for (const upg of storedUpgrades) {
    if (!upg?.email) continue;
    const ue = upg.email.toLowerCase();
    const prev = upgradesByInvitee.get(ue) || { count: 0, coins: 0, fcfa: 0, plan: upg.planId, planLabel: upg.planLabel };
    prev.count += 1;
    prev.coins += Number(upg.coinsEarned) || 0;
    prev.fcfa += Number(upg.fcfaEarned) || 0;
    prev.plan = upg.planId || prev.plan;
    prev.planLabel = upg.planLabel || prev.planLabel;
    upgradesByInvitee.set(ue, prev);
  }

  if (Array.isArray(ledger)) {
    for (const tx of ledger) {
      if (!tx?.email || (tx.type !== "no_ads_vip" && tx.type !== "adult_vip")) continue;
      const ue = String(tx.email).toLowerCase();
      if (!signupMap.has(ue) || Number(tx.amountFcfa || 0) <= 0) continue;
      if (!upgradesByInvitee.has(ue)) {
        const tier = resolveReferralUpgradeTier(tx.type, tx.type, tx.days, tx.amountFcfa);
        upgradesByInvitee.set(ue, {
          count: 1,
          coins: tier.coins,
          fcfa: tier.fcfa,
          plan: tx.type,
          planLabel: tier.label
        });
      }
    }
  }

  let coinsEarnedSignup = 0;
  let fcfaEarnedSignup = 0;
  let coinsEarnedPro = 0;
  let fcfaEarnedPro = 0;
  let proUpgradesCount = 0;

  const referrals = [];
  for (const entry of signupMap.values()) {
    coinsEarnedSignup += entry.coinsEarned;
    fcfaEarnedSignup += entry.fcfaEarned;
    const upg = upgradesByInvitee.get(entry.email);
    if (upg) {
      proUpgradesCount += upg.count;
      coinsEarnedPro += upg.coins;
      fcfaEarnedPro += upg.fcfa;
    }
    referrals.push({
      emailMasked: maskEmail(entry.email),
      name: entry.name,
      joinedAt: entry.joinedAt,
      upgraded: Boolean(upg),
      upgradesCount: upg ? upg.count : 0,
      plan: upg ? upg.plan : null,
      planLabel: upg ? upg.planLabel : null,
      coinsEarned: entry.coinsEarned + (upg ? upg.coins : 0),
      fcfaEarned: entry.fcfaEarned + (upg ? upg.fcfa : 0)
    });
  }

  referrals.sort((a, b) => (b.joinedAt || 0) - (a.joinedAt || 0));

  return {
    referralCode,
    referralLink,
    stats: {
      totalSignups: Math.max(referrals.length, Number(uRec.referralCount) || 0),
      proUpgradesCount,
      coinsEarnedSignup,
      coinsEarnedPro,
      totalCoinsEarned: coinsEarnedSignup + coinsEarnedPro,
      fcfaEarnedSignup,
      fcfaEarnedPro,
      totalFcfaEarned: fcfaEarnedSignup + fcfaEarnedPro
    },
    rewardsConfig: REFERRAL_REWARDS_CONFIG,
    referrals: referrals.slice(0, 50)
  };
}

export async function getActiveSharedAccessForMember(memberEmail, usersMap = null) {
  const cleanMember = String(memberEmail || "").trim().toLowerCase();
  if (!cleanMember) return null;

  const shares = (await storeGet(KEY_SUB_SHARES, {})) || {};
  const users = usersMap || (await storeGet(KEY_USERS, {})) || {};
  const now = Date.now();

  for (const [ownerEmail, ownerData] of Object.entries(shares)) {
    if (!ownerData || !Array.isArray(ownerData.slots)) continue;
    const activeSlot = ownerData.slots.find(
      (s) => s && s.status === "active" && String(s.redeemedBy || "").toLowerCase() === cleanMember
    );
    if (!activeSlot) continue;
    const ownerRec = users[ownerEmail.toLowerCase()];
    const ownerNoAdsUntil = Number(ownerRec?.noAdsVipUntil || 0);
    if (ownerNoAdsUntil <= now) continue;

    return {
      active: true,
      isShared: true,
      slotId: activeSlot.slotId,
      ownerEmail: ownerEmail.toLowerCase(),
      ownerEmailMasked: maskEmail(ownerEmail),
      ownerName: ownerRec?.name || ownerEmail.split("@")[0],
      expiresAt: ownerNoAdsUntil
    };
  }
  return null;
}

export function getUserSubscriptionTier(uRec, sharedAccess = null) {
  const now = Date.now();
  const ownNoAds = Number(uRec?.noAdsVipUntil || 0);
  const ownAdult = Number(uRec?.adultVipUntil || 0);
  const ownAdFree = Number(uRec?.adFreeUntil || 0);
  const sharedExp = sharedAccess?.active ? Number(sharedAccess.expiresAt || 0) : 0;
  const effectiveNoAds = Math.max(ownNoAds, sharedExp);

  const declaredTier = String(uRec?.activePlanTier || "").toLowerCase();
  const declaredPlanId = String(uRec?.activePlanId || "").toLowerCase();
  const isOwnPro = ownNoAds > now && (declaredTier === "pro" || declaredPlanId.startsWith("pro_")) && declaredTier !== "vip";

  let tier = "free";
  let tierLabel = "Gratuit";
  if (effectiveNoAds > now && !isOwnPro) {
    tier = "vip_noads";
    tierLabel = ownNoAds > now ? (ownAdult > now ? "VIP +18" : "VIP") : "VIP Partagé";
  } else if (isOwnPro) {
    tier = "pro";
    tierLabel = ownAdult > now ? "Pro +18" : "Pro";
  } else if (ownAdult > now) {
    tier = "adult_vip";
    tierLabel = "Adulte +18";
  } else if (ownAdFree > now) {
    tier = "ad_free";
    tierLabel = "Sans Pubs";
  }

  let features = [];
  const hasPaidOrPromoVip = ownNoAds > now || ownAdult > now || sharedExp > now;
  if (hasPaidOrPromoVip) {
    if (Array.isArray(uRec?.planFeatures) && uRec.planFeatures.length > 0 && Number(uRec?.activePlanUntil || effectiveNoAds || ownAdult) > now) {
      features = Array.from(new Set(uRec.planFeatures));
    } else if (tier === "vip_noads") {
      features = ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party", "family_share", "visual_search"];
    } else if (tier === "pro") {
      features = ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party"];
    } else {
      features = ["no_ads", "hd_4k"];
    }
    if (ownAdult > now && !features.includes("adult_pro")) features.push("adult_pro");
  } else if (ownAdFree > now) {
    features = ["no_ads"];
  }

  let maxScreens = 1;
  let maxProfiles = 1;
  if (tier === "vip_noads") {
    maxScreens = ownNoAds > now ? Math.max(4, Number(uRec?.planMaxScreens) || 4) : 1;
    maxProfiles = ownNoAds > now ? 5 : 1;
  } else if (tier === "pro") {
    maxScreens = Math.max(2, Number(uRec?.planMaxScreens) || 2);
    maxProfiles = 3;
  } else if (tier === "adult_vip") {
    maxScreens = Math.max(2, Number(uRec?.planMaxScreens) || 2);
    maxProfiles = 1;
  }

  const canShare = tier === "vip_noads" && ownNoAds > now;
  const fallbackName = (ownNoAds > now || ownAdult > now || sharedExp > now) ? tierLabel : (ownAdFree > now ? "Sans Pubs" : "Gratuit");
  return {
    tier,
    tierLabel,
    effectiveNoAdsVipUntil: effectiveNoAds,
    effectiveAdultVipUntil: ownAdult,
    canShare,
    features,
    maxScreens,
    maxProfiles,
    activePlanName: (hasPaidOrPromoVip && uRec?.activePlanName) ? uRec.activePlanName : fallbackName,
    subscriptionExpiresAt: ownNoAds > now ? ownNoAds : Math.max(ownAdult, sharedExp)
  };
}

export async function getShareStatusForUser(email, origin = "https://kibangoutv.online", usersMap = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const users = usersMap || (await storeGet(KEY_USERS, {})) || {};
  const uRec = users[cleanEmail] || {};
  const sharedAccess = await getActiveSharedAccessForMember(cleanEmail, users);
  const tierInfo = getUserSubscriptionTier(uRec, sharedAccess);

  const shares = (await storeGet(KEY_SUB_SHARES, {})) || {};
  const rawSlots = Array.isArray(shares[cleanEmail]?.slots) ? shares[cleanEmail].slots : [];
  const cleanOrigin = String(origin || "https://kibangoutv.online").replace(/\/+$/, "");

  const nonRevoked = rawSlots.filter((s) => s && s.status !== "revoked");
  const slots = nonRevoked.map((s) => ({
    slotId: s.slotId,
    token: s.token,
    inviteUrl: `${cleanOrigin}/?share=${encodeURIComponent(s.token)}`,
    status: s.status,
    createdAt: s.createdAt,
    redeemedByMasked: s.redeemedBy ? maskEmail(s.redeemedBy) : null,
    redeemedByName: s.redeemedByName || null,
    redeemedAt: s.redeemedAt || null
  }));

  return {
    canShare: tierInfo.canShare,
    tier: tierInfo.tier,
    tierLabel: tierInfo.tierLabel,
    subscriptionExpiresAt: tierInfo.subscriptionExpiresAt,
    maxSlots: MAX_SHARED_SLOTS,
    usedSlots: slots.length,
    availableSlots: Math.max(0, MAX_SHARED_SLOTS - slots.length),
    slots,
    sharedAccess: sharedAccess
      ? {
          active: true,
          slotId: sharedAccess.slotId,
          ownerName: sharedAccess.ownerName,
          ownerEmailMasked: sharedAccess.ownerEmailMasked,
          expiresAt: sharedAccess.expiresAt
        }
      : null
  };
}

export async function createShareSlotForUser(email, origin = "https://kibangoutv.online") {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const users = (await storeGet(KEY_USERS, {})) || {};
  const uRec = users[cleanEmail] || {};
  const now = Date.now();

  if (Number(uRec.noAdsVipUntil || 0) <= now) {
    return {
      ok: false,
      status: 403,
      error: "Un abonnement VIP Sans-Pubs ou Pro actif est requis pour partager votre accès."
    };
  }

  const shares = (await storeGet(KEY_SUB_SHARES, {})) || {};
  const ownerRec = shares[cleanEmail] || { slots: [] };
  if (!Array.isArray(ownerRec.slots)) ownerRec.slots = [];

  const liveSlots = ownerRec.slots.filter((s) => s && s.status !== "revoked");
  if (liveSlots.length >= MAX_SHARED_SLOTS) {
    return {
      ok: false,
      status: 409,
      error: `Limite de ${MAX_SHARED_SLOTS} partages atteinte. Révoquez un accès existant pour en créer un nouveau.`
    };
  }

  const token = `KIBSHR-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
  const slotId = `shr_${now}_${crypto.randomBytes(4).toString("hex")}`;
  const newSlot = {
    slotId,
    token,
    status: "pending",
    createdAt: now,
    redeemedBy: null,
    redeemedByName: null,
    redeemedAt: null,
    revokedAt: null
  };

  ownerRec.slots.unshift(newSlot);
  shares[cleanEmail] = ownerRec;
  await storeSet(KEY_SUB_SHARES, shares);

  const cleanOrigin = String(origin || "https://kibangoutv.online").replace(/\/+$/, "");
  const usedSlots = liveSlots.length + 1;
  return {
    ok: true,
    status: 200,
    slot: {
      slotId: newSlot.slotId,
      token: newSlot.token,
      inviteUrl: `${cleanOrigin}/?share=${encodeURIComponent(newSlot.token)}`,
      status: newSlot.status,
      createdAt: newSlot.createdAt,
      redeemedByMasked: null,
      redeemedByName: null,
      redeemedAt: null
    },
    maxSlots: MAX_SHARED_SLOTS,
    usedSlots,
    availableSlots: Math.max(0, MAX_SHARED_SLOTS - usedSlots)
  };
}

export async function redeemShareTokenForUser(memberEmail, rawToken) {
  const cleanMember = String(memberEmail || "").trim().toLowerCase();
  const cleanToken = String(rawToken || "").trim().toUpperCase();
  if (!cleanMember || !cleanToken) {
    return { ok: false, status: 400, error: "Code ou lien de partage invalide." };
  }

  const users = (await storeGet(KEY_USERS, {})) || {};
  const memberRec = users[cleanMember] || {};
  const shares = (await storeGet(KEY_SUB_SHARES, {})) || {};
  const now = Date.now();

  const existingShared = await getActiveSharedAccessForMember(cleanMember, users);
  if (existingShared) {
    return {
      ok: false,
      status: 409,
      error: `Vous bénéficiez déjà d'un accès partagé par ${existingShared.ownerName}. Quittez-le d'abord si vous souhaitez changer.`
    };
  }

  for (const [ownerEmail, ownerData] of Object.entries(shares)) {
    if (!ownerData || !Array.isArray(ownerData.slots)) continue;
    const slot = ownerData.slots.find((s) => s && String(s.token || "").toUpperCase() === cleanToken);
    if (!slot) continue;

    if (ownerEmail.toLowerCase() === cleanMember) {
      return { ok: false, status: 400, error: "Vous ne pouvez pas utiliser votre propre lien de partage." };
    }
    if (slot.status === "revoked") {
      return { ok: false, status: 410, error: "Ce lien de partage a été révoqué." };
    }
    if (slot.status === "active") {
      return { ok: false, status: 409, error: "Ce lien de partage a déjà été utilisé par un autre compte." };
    }

    const ownerRec = users[ownerEmail.toLowerCase()];
    const ownerExpiresAt = Number(ownerRec?.noAdsVipUntil || 0);
    if (ownerExpiresAt <= now) {
      return { ok: false, status: 410, error: "L'abonnement du parrain n'est plus actif." };
    }

    slot.status = "active";
    slot.redeemedBy = cleanMember;
    slot.redeemedByName = memberRec.name || cleanMember.split("@")[0];
    slot.redeemedAt = now;
    await storeSet(KEY_SUB_SHARES, shares);

    return {
      ok: true,
      status: 200,
      sharedAccess: {
        active: true,
        slotId: slot.slotId,
        ownerName: ownerRec?.name || ownerEmail.split("@")[0],
        ownerEmailMasked: maskEmail(ownerEmail),
        expiresAt: ownerExpiresAt
      }
    };
  }

  return { ok: false, status: 404, error: "Lien de partage introuvable ou expiré." };
}

export async function revokeShareSlotForUser(actorEmail, slotId) {
  const cleanActor = String(actorEmail || "").trim().toLowerCase();
  const cleanSlotId = String(slotId || "").trim();
  if (!cleanActor || !cleanSlotId) {
    return { ok: false, status: 400, error: "slotId requis." };
  }

  const shares = (await storeGet(KEY_SUB_SHARES, {})) || {};
  const now = Date.now();

  // Owner revoking their own slot
  const ownerRec = shares[cleanActor];
  if (ownerRec && Array.isArray(ownerRec.slots)) {
    const target = ownerRec.slots.find((s) => s && s.slotId === cleanSlotId && s.status !== "revoked");
    if (target) {
      target.status = "revoked";
      target.revokedAt = now;
      await storeSet(KEY_SUB_SHARES, shares);
      const remaining = ownerRec.slots.filter((s) => s && s.status !== "revoked").length;
      return {
        ok: true,
        status: 200,
        slotId: cleanSlotId,
        usedSlots: remaining,
        availableSlots: Math.max(0, MAX_SHARED_SLOTS - remaining)
      };
    }
  }

  // Member leaving a shared slot they redeemed
  for (const ownerData of Object.values(shares)) {
    if (!ownerData || !Array.isArray(ownerData.slots)) continue;
    const memberSlot = ownerData.slots.find(
      (s) =>
        s &&
        s.slotId === cleanSlotId &&
        s.status === "active" &&
        String(s.redeemedBy || "").toLowerCase() === cleanActor
    );
    if (memberSlot) {
      memberSlot.status = "revoked";
      memberSlot.revokedAt = now;
      await storeSet(KEY_SUB_SHARES, shares);
      return { ok: true, status: 200, slotId: cleanSlotId, leftSharedAccess: true };
    }
  }

  return { ok: false, status: 404, error: "Emplacement de partage introuvable ou non autorisé." };
}

export async function getAmbassadorPayoutSummary(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const [refStats, wallets, payoutsMap, users] = await Promise.all([
    getReferralStatsForUser(cleanEmail),
    storeGet(KEY_WALLETS, {}),
    storeGet(KEY_AMBASSADOR_PAYOUTS, {}),
    storeGet(KEY_USERS, {})
  ]);
  const uRec = (users && users[cleanEmail]) || {};
  const wallet = (wallets && wallets[cleanEmail]) || { coins: 0, earned: 0, spent: 0 };
  const userPayouts = Array.isArray(payoutsMap?.[cleanEmail]) ? payoutsMap[cleanEmail] : [];
  const withdrawnFcfa = userPayouts.reduce((s, p) => s + (Number(p?.fcfaAmount) || 0), 0);
  const grossFcfa = Number(refStats?.stats?.totalFcfaEarned || 0);
  const availableFcfa = Math.max(0, grossFcfa - withdrawnFcfa);
  const walletCoins = Math.max(0, Number(wallet.coins || 0));
  const coinValueFcfa = 2; // 500 coins = 1 000 FCFA
  const minThresholdFcfa = 1000;

  return {
    availableFcfa,
    grossFcfa,
    withdrawnFcfa,
    walletCoins,
    convertibleFromCoinsFcfa: walletCoins * coinValueFcfa,
    totalWithdrawableFcfa: availableFcfa + walletCoins * coinValueFcfa,
    coinValueFcfa,
    minThresholdFcfa,
    vipMonthlyCostFcfa: 1000,
    autoRenewVip: Boolean(uRec.ambassadorAutoRenewVip),
    history: userPayouts.slice(0, 20)
  };
}

export async function requestAmbassadorPayout(email, payload = {}) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!cleanEmail) return { ok: false, status: 401, error: "Connexion requise." };

  const mode = String(payload.mode || "mobile_money").trim();
  if (mode === "toggle_autorenew") {
    const users = (await storeGet(KEY_USERS, {})) || {};
    if (!users[cleanEmail]) return { ok: false, status: 404, error: "Compte introuvable." };
    users[cleanEmail].ambassadorAutoRenewVip = Boolean(payload.enabled);
    await storeSet(KEY_USERS, users);
    return { ok: true, autoRenewVip: Boolean(payload.enabled) };
  }

  return await withEntityLock(`payout:${cleanEmail}`, async () => {
    const summary = await getAmbassadorPayoutSummary(cleanEmail);
    const minFcfa = summary.minThresholdFcfa;

    if (mode === "vip_renew") {
      const neededFcfa = summary.vipMonthlyCostFcfa;
      if (summary.totalWithdrawableFcfa < neededFcfa) {
        return {
          ok: false,
          status: 400,
          error: `Solde insuffisant (${summary.totalWithdrawableFcfa} FCFA disponibles sur ${neededFcfa} FCFA requis pour 30j VIP).`
        };
      }
      const useFcfa = Math.min(summary.availableFcfa, neededFcfa);
      const remainFcfa = neededFcfa - useFcfa;
      const coinsNeeded = Math.ceil(remainFcfa / summary.coinValueFcfa);

      if (coinsNeeded > 0) {
        const debit = await debitWalletCoinsIdempotent(
          cleanEmail,
          coinsNeeded,
          "Renouvellement Ambassadeur VIP 30j",
          "ambassador_vip_renew",
          `amb_vip_${cleanEmail}_${Math.floor(Date.now() / 10000)}`
        );
        if (!debit.ok) {
          return { ok: false, status: 400, error: debit.error || "Coins insuffisants pour compléter le renouvellement VIP." };
        }
      }

      const users = (await storeGet(KEY_USERS, {})) || {};
      const now = Date.now();
      const uRec = users[cleanEmail] || { email: cleanEmail };
      uRec.noAdsVipUntil = Math.max(now, Number(uRec.noAdsVipUntil || 0)) + 30 * 86400000;
      users[cleanEmail] = uRec;
      await storeSet(KEY_USERS, users);

      const payoutsMap = (await storeGet(KEY_AMBASSADOR_PAYOUTS, {})) || {};
      const list = Array.isArray(payoutsMap[cleanEmail]) ? payoutsMap[cleanEmail] : [];
      const entry = {
        id: `vip_${now}_${crypto.randomBytes(3).toString("hex")}`,
        mode: "vip_renew",
        fcfaAmount: useFcfa,
        coinsUsed: coinsNeeded,
        network: "VIP Sans-Pubs (30 jours)",
        phone: "-",
        status: "completed",
        ts: now
      };
      list.unshift(entry);
      payoutsMap[cleanEmail] = list.slice(0, 50);
      await storeSet(KEY_AMBASSADOR_PAYOUTS, payoutsMap);

      return { ok: true, entry, noAdsVipUntil: uRec.noAdsVipUntil, summary: await getAmbassadorPayoutSummary(cleanEmail) };
    }

    const network = String(payload.network || "airtel").trim().slice(0, 32);
    const phone = String(payload.phone || "").trim().replace(/\s+/g, "").slice(0, 24);
    if (!phone || phone.length < 7) {
      return { ok: false, status: 400, error: "Numéro Mobile Money valide requis (ex: 05/06...)." };
    }

    const requestedFcfa = Math.max(minFcfa, Math.floor(Number(payload.amountFcfa) || summary.totalWithdrawableFcfa));
    const amountToPayout = Math.min(requestedFcfa, summary.totalWithdrawableFcfa);
    if (amountToPayout < minFcfa) {
      return {
        ok: false,
        status: 400,
        error: `Seuil minimum de retrait non atteint (${amountToPayout} / ${minFcfa} FCFA).`
      };
    }

    const useFcfa = Math.min(summary.availableFcfa, amountToPayout);
    const remainFcfa = amountToPayout - useFcfa;
    const coinsNeeded = Math.ceil(remainFcfa / summary.coinValueFcfa);
    if (coinsNeeded > summary.walletCoins) {
      return { ok: false, status: 400, error: "Solde coins insuffisant pour ce montant." };
    }

    if (coinsNeeded > 0) {
      const debit = await debitWalletCoinsIdempotent(
        cleanEmail,
        coinsNeeded,
        `Retrait Ambassadeur ${amountToPayout} FCFA`,
        "ambassador_payout",
        `amb_pay_${cleanEmail}_${Math.floor(Date.now() / 10000)}`
      );
      if (!debit.ok) {
        return { ok: false, status: 400, error: debit.error || "Solde coins insuffisant pour ce montant." };
      }
    }

    const now = Date.now();
    const payoutsMap = (await storeGet(KEY_AMBASSADOR_PAYOUTS, {})) || {};
    const list = Array.isArray(payoutsMap[cleanEmail]) ? payoutsMap[cleanEmail] : [];
    const entry = {
      id: `pay_${now}_${crypto.randomBytes(3).toString("hex")}`,
      mode: "mobile_money",
      fcfaAmount: amountToPayout,
      referralFcfaUsed: useFcfa,
      coinsUsed: coinsNeeded,
      network: /mtn|momo/i.test(network) ? "MTN MoMo" : "Airtel Money",
      phone,
      status: "pending",
      ts: now
    };
    list.unshift(entry);
    payoutsMap[cleanEmail] = list.slice(0, 50);
    await storeSet(KEY_AMBASSADOR_PAYOUTS, payoutsMap);

    return { ok: true, entry, summary: await getAmbassadorPayoutSummary(cleanEmail) };
  });
}
