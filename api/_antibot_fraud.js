import crypto from "node:crypto";
import { appendAuditLog, storeGet, storeSet } from "./_store.js";
import {
  constantTimeEqual,
  getClientIp,
  getHeader,
  isProductionEnv,
  parseCookies,
  signHmacToken,
  verifyHmacToken,
  verifyTotp
} from "./_security.js";

export const KEY_ADMIN_ACCOUNTS = "kibangou_admin_accounts";
export const KEY_ADMIN_SESSIONS = "kibangou_admin_sessions";
export const KEY_REVOKED_TOKENS = "kibangou_revoked_tokens";
export const KEY_FRAUD_EVENTS = "kibangou_fraud_events";
export const KEY_RISK_PROFILES = "kibangou_risk_profiles";
export const KEY_TURNSTILE_REPLAY = "kibangou_turnstile_used";

const memTurnstileUsed = new Map();
const memRiskState = new Map();
const MAX_MEM_TURNSTILE = 4000;
const MAX_MEM_RISK = 5000;

/**
 * Matrice RBAC granulaire des 7 rôles administrateurs exigés par le cahier des charges.
 */
export const ADMIN_ROLES_MATRIX = Object.freeze({
  super_admin: [
    "dashboard:read",
    "providers:read",
    "providers:write",
    "catalog:read",
    "catalog:write",
    "channels:test",
    "channels:clean",
    "radar:read",
    "radar:write",
    "users:read",
    "users:moderate",
    "users:vip",
    "users:delete",
    "finance:read",
    "finance:write",
    "plans:write",
    "ads:read",
    "ads:write",
    "security:read",
    "security:write",
    "admins:manage",
    "secrets:write"
  ],
  admin: [
    "dashboard:read",
    "providers:read",
    "providers:write",
    "catalog:read",
    "catalog:write",
    "channels:test",
    "channels:clean",
    "radar:read",
    "radar:write",
    "users:read",
    "users:moderate",
    "users:vip",
    "finance:read",
    "finance:write",
    "plans:write",
    "ads:read",
    "ads:write",
    "security:read",
    "security:write"
  ],
  moderator: [
    "dashboard:read",
    "catalog:read",
    "radar:read",
    "radar:write",
    "users:read",
    "users:moderate",
    "security:read"
  ],
  catalog_manager: [
    "dashboard:read",
    "providers:read",
    "providers:write",
    "catalog:read",
    "catalog:write",
    "channels:test",
    "channels:clean",
    "radar:read",
    "radar:write"
  ],
  finance_manager: [
    "dashboard:read",
    "finance:read",
    "finance:write",
    "plans:write",
    "users:read",
    "users:vip"
  ],
  ads_manager: [
    "dashboard:read",
    "ads:read",
    "ads:write"
  ],
  support: [
    "dashboard:read",
    "users:read",
    "catalog:read",
    "security:read"
  ]
});

export function normalizeAdminRole(rawRole) {
  const r = String(rawRole || "").trim().toLowerCase();
  if (r === "superadmin" || r === "super_admin") return "super_admin";
  if (ADMIN_ROLES_MATRIX[r]) return r;
  return "support";
}

export function adminRoleHasPermission(role, permission) {
  const norm = normalizeAdminRole(role);
  const perms = ADMIN_ROLES_MATRIX[norm] || [];
  return perms.includes(permission);
}

export function hashAdminPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyAdminPasswordHash(password, stored) {
  const raw = String(stored || "");
  if (!raw.startsWith("scrypt$")) return false;
  const [, salt, hashHex] = raw.split("$");
  if (!salt || !hashHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return constantTimeEqual(derived, hashHex);
}

export function generateBase32TotpSecret(byteLen = 20) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = crypto.randomBytes(byteLen);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += alphabet[(value << (5 - bits)) & 31];
  }
  return out;
}

/**
 * Crée une session administrateur distincte, révocable, avec jeton CSRF dédié.
 */
export async function createAdminSession({
  adminId = "root",
  email = "root@admin.kibangoutv.online",
  name = "Super Administrateur",
  role = "super_admin",
  req = null,
  ttlSec = 8 * 3600
} = {}) {
  const jti = `adm_${Date.now()}_${crypto.randomBytes(10).toString("hex")}`;
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const normRole = normalizeAdminRole(role);
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + Math.max(300, Number(ttlSec) || 8 * 3600);

  const sessionsMap = (await storeGet(KEY_ADMIN_SESSIONS, {})) || {};
  // Purge expired sessions
  for (const [k, s] of Object.entries(sessionsMap)) {
    if (!s || (s.expSec && s.expSec < nowSec)) {
      delete sessionsMap[k];
    }
  }

  sessionsMap[jti] = {
    jti,
    adminId,
    email,
    name,
    role: normRole,
    csrfToken,
    ip: req ? getClientIp(req) : "unknown",
    ua: req ? String(getHeader(req, "user-agent") || "").slice(0, 140) : "",
    createdAt: Date.now(),
    expSec,
    revoked: false
  };
  await storeSet(KEY_ADMIN_SESSIONS, sessionsMap);

  const token = signHmacToken(
    {
      jti,
      sub: adminId,
      email,
      name,
      role: normRole,
      csrf: csrfToken,
      exp: expSec
    },
    { aud: "kibangoutv-admin" }
  );

  return { token, jti, csrfToken, role: normRole, expSec, permissions: ADMIN_ROLES_MATRIX[normRole] || [] };
}

export async function revokeAdminSession(jti) {
  if (!jti) return false;
  const sessionsMap = (await storeGet(KEY_ADMIN_SESSIONS, {})) || {};
  if (sessionsMap[jti]) {
    sessionsMap[jti].revoked = true;
    sessionsMap[jti].revokedAt = Date.now();
    await storeSet(KEY_ADMIN_SESSIONS, sessionsMap);
  }
  const revList = (await storeGet(KEY_REVOKED_TOKENS, {})) || {};
  revList[jti] = Date.now() + 7 * 86400_000;
  await storeSet(KEY_REVOKED_TOKENS, revList);
  return true;
}

/**
 * Construit un cookie administrateur strictement Host-Only (aucun attribut Domain= partagé).
 */
export function buildAdminHostOnlyCookie(token, isHttps, maxAgeSec = 8 * 3600) {
  const parts = [
    `kibangou_admin=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Résout le contexte administrateur complet avec vérification d'audience, révocation, rôle RBAC et CSRF.
 */
export async function resolveAdminContext(req, { requireCsrf = false } = {}) {
  const internalKey = getHeader(req, "x-internal-key");
  const envKey = String(process.env.ADMIN_KEY || "").trim();
  if (internalKey && envKey && envKey.length >= 12 && constantTimeEqual(internalKey, envKey)) {
    return {
      ok: true,
      adminId: "internal_service",
      name: "Service Interne",
      role: "super_admin",
      permissions: ADMIN_ROLES_MATRIX.super_admin,
      via: "internal_key"
    };
  }

  const cookies = parseCookies(req);
  const bearer = getHeader(req, "authorization").replace(/^Bearer\s+/i, "").trim();
  const rawToken = cookies["kibangou_admin"] || (bearer && !cookies["kibangou_session"] ? bearer : "");
  const usedCookie = Boolean(cookies["kibangou_admin"]);

  if (!rawToken) {
    return { ok: false, status: 401, error: "Authentification administrateur requise." };
  }

  // Strict audience isolation: client kibangoutv-app tokens are ALWAYS rejected here
  const parsed = verifyHmacToken(rawToken, {
    expectedAud: "kibangoutv-admin",
    allowLegacyNoAud: false
  });
  if (!parsed) {
    return { ok: false, status: 401, error: "Session administrateur invalide ou expirée." };
  }

  if (parsed.jti) {
    const [sessionsMap, revokedMap] = await Promise.all([
      storeGet(KEY_ADMIN_SESSIONS, {}),
      storeGet(KEY_REVOKED_TOKENS, {})
    ]);
    if (revokedMap?.[parsed.jti] || sessionsMap?.[parsed.jti]?.revoked) {
      return { ok: false, status: 401, error: "Session administrateur révoquée." };
    }
  }

  if (requireCsrf && usedCookie && parsed.csrf) {
    const headerCsrf = getHeader(req, "x-csrf-token").trim();
    if (!headerCsrf || !constantTimeEqual(headerCsrf, String(parsed.csrf))) {
      return { ok: false, status: 403, error: "Jeton CSRF administrateur manquant ou invalide." };
    }
  }

  const normRole = normalizeAdminRole(parsed.role);
  return {
    ok: true,
    jti: parsed.jti || "",
    adminId: parsed.sub || "root",
    email: parsed.email || "",
    name: parsed.name || "Administrateur",
    role: normRole,
    csrfToken: parsed.csrf || "",
    permissions: ADMIN_ROLES_MATRIX[normRole] || [],
    via: usedCookie ? "cookie" : "bearer"
  };
}

/**
 * Authentifie un compte administrateur nommé (RBAC + MFA TOTP) ou la clé racine Super Admin.
 */
export async function authenticateAdminLogin({ email = "", password = "", key = "", totpCode = "" } = {}) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanTotp = String(totpCode || "").trim();

  if (cleanEmail) {
    const accounts = (await storeGet(KEY_ADMIN_ACCOUNTS, {})) || {};
    const acc = accounts[cleanEmail];
    if (!acc || acc.disabled) {
      return { ok: false, status: 401, error: "Identifiants administrateur invalides." };
    }
    if (!verifyAdminPasswordHash(password || key, acc.passwordHash)) {
      return { ok: false, status: 401, error: "Identifiants administrateur invalides." };
    }
    if (acc.totpSecret || isProductionEnv()) {
      if (!acc.totpSecret) {
        return { ok: false, status: 403, mfaRequired: true, error: "MFA TOTP obligatoire non configuré sur ce compte admin." };
      }
      if (!cleanTotp) {
        return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (6 chiffres) requis." };
      }
      if (!verifyTotp(acc.totpSecret, cleanTotp)) {
        return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (TOTP) invalide." };
      }
    }
    return {
      ok: true,
      adminId: acc.id || cleanEmail,
      email: cleanEmail,
      name: acc.name || cleanEmail,
      role: normalizeAdminRole(acc.role)
    };
  }

  // Root Super Admin key authentication
  const expectedKey = String(process.env.ADMIN_KEY || "").trim();
  if (!expectedKey) {
    return { ok: false, status: 503, error: "ADMIN_KEY non configuré sur le serveur." };
  }
  if (!constantTimeEqual(String(key || password || ""), expectedKey)) {
    return { ok: false, status: 401, error: "Clé administrateur incorrecte." };
  }
  const rootTotp = String(process.env.ADMIN_TOTP_SECRET || "").trim();
  const enforceMfa = Boolean(rootTotp) || process.env.ADMIN_ENFORCE_MFA === "true";
  if (enforceMfa) {
    if (!rootTotp) {
      return { ok: false, status: 503, mfaRequired: true, error: "ADMIN_TOTP_SECRET requis lorsque MFA obligatoire est activé." };
    }
    if (!cleanTotp) {
      return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (TOTP) requis." };
    }
    if (!verifyTotp(rootTotp, cleanTotp)) {
      return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (TOTP) invalide." };
    }
  }
  return {
    ok: true,
    adminId: "root",
    email: String(process.env.ADMIN_EMAIL || "superadmin@kibangoutv.online"),
    name: "Super Administrateur",
    role: "super_admin"
  };
}

/**
 * Validation Cloudflare Turnstile côté serveur (Siteverify canonique + anti-rejeu + vérification action & hostname).
 */
export function getExpectedTurnstileHostnames() {
  const raw = String(process.env.TURNSTILE_HOSTNAMES || "").trim();
  if (raw) {
    const list = raw.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (isProductionEnv()) {
      return new Set(list.filter((h) => h !== "localhost" && h !== "127.0.0.1"));
    }
    return new Set(list);
  }
  const defaults = [
    "kibangoutv.online",
    "www.kibangoutv.online",
    "admin.kibangoutv.online",
    "kibangoumboungoujustesatisfait0647307010002.kibangoutv.online"
  ];
  if (!isProductionEnv()) {
    defaults.push("localhost", "127.0.0.1");
  }
  return new Set(defaults);
}

export async function verifyTurnstileServerSide({
  token,
  expectedAction = "",
  clientIp = "",
  secretOverride = null,
  expectedHostnamesOverride = null,
  siteverifyFetcher = fetch
} = {}) {
  const secret = secretOverride !== null ? secretOverride : String(process.env.TURNSTILE_SECRET || "").trim();
  if (!secret) {
    if (isProductionEnv() && process.env.TURNSTILE_REQUIRED === "true") {
      return { ok: false, code: "turnstile_unconfigured", error: "Vérification anti-bot indisponible." };
    }
    return { ok: true, skipped: true };
  }

  if (typeof token !== "string" || token.trim().length === 0 || token.length > 2048) {
    return { ok: false, code: "missing_or_invalid_token", error: "Vérification de sécurité requise (Turnstile)." };
  }
  const cleanToken = token.trim();
  const tokenHash = crypto.createHash("sha256").update(cleanToken).digest("hex");

  // Single-use anti-replay check (memory + KV store)
  const now = Date.now();
  const memExp = memTurnstileUsed.get(tokenHash);
  if (memExp && memExp > now) {
    return { ok: false, code: "token_replayed", error: "Jeton de sécurité déjà utilisé (rejeu refusé)." };
  }
  const kvUsed = (await storeGet(KEY_TURNSTILE_REPLAY, {})) || {};
  if (kvUsed[tokenHash] && kvUsed[tokenHash] > now) {
    return { ok: false, code: "token_replayed", error: "Jeton de sécurité déjà utilisé (rejeu refusé)." };
  }

  const expectedHosts = expectedHostnamesOverride instanceof Set
    ? expectedHostnamesOverride
    : getExpectedTurnstileHostnames();
  if (expectedHosts.size === 0) {
    return { ok: false, code: "empty_hostname_allowlist", error: "Configuration domaine anti-bot invalide." };
  }

  let result = null;
  try {
    const r = await siteverifyFetcher("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        secret,
        response: cleanToken,
        ...(clientIp ? { remoteip: clientIp } : {})
      })
    });
    if (!r.ok) {
      return { ok: false, code: `siteverify_http_${r.status}`, error: "Échec de vérification anti-bot." };
    }
    result = await r.json();
  } catch {
    return { ok: false, code: "siteverify_unreachable", error: "Service de vérification anti-bot injoignable." };
  }

  if (!result || result.success !== true) {
    const errCodes = Array.isArray(result?.["error-codes"]) ? result["error-codes"] : [];
    const isExpired = errCodes.includes("timeout-or-duplicate");
    return {
      ok: false,
      code: isExpired ? "token_expired_or_duplicate" : "siteverify_rejected",
      errorCodes: errCodes,
      error: isExpired ? "Jeton de sécurité expiré ou déjà utilisé." : "Vérification anti-bot refusée."
    };
  }

  if (expectedAction && String(result.action || "") !== expectedAction) {
    return { ok: false, code: "action_mismatch", error: "Contexte d'action anti-bot invalide." };
  }

  const verifiedHost = String(result.hostname || "").trim().toLowerCase();
  if (!verifiedHost || !expectedHosts.has(verifiedHost)) {
    return { ok: false, code: "hostname_mismatch", error: "Domaine de vérification non autorisé." };
  }

  if (result.challenge_ts) {
    const tsMs = Date.parse(result.challenge_ts);
    if (!Number.isNaN(tsMs) && now - tsMs > 5 * 60_000) {
      return { ok: false, code: "token_expired", error: "Jeton de sécurité expiré." };
    }
  }

  // Mark redeemed (TTL 10 minutes)
  const expAt = now + 10 * 60_000;
  if (memTurnstileUsed.size >= MAX_MEM_TURNSTILE) memTurnstileUsed.clear();
  memTurnstileUsed.set(tokenHash, expAt);

  const nextKv = {};
  for (const [k, v] of Object.entries(kvUsed)) {
    if (v > now) nextKv[k] = v;
  }
  nextKv[tokenHash] = expAt;
  await storeSet(KEY_TURNSTILE_REPLAY, nextKv).catch(() => {});

  return { ok: true, hostname: verifiedHost, action: result.action || "" };
}

/**
 * Moteur comportemental Anti-Bot, Anti-Scraping et Anti-Fraude à 4 niveaux de risque progressifs.
 * Ne bloque jamais aveuglément les technologies d'assistance ni les robots d'indexation légitimes sur GET public.
 */
const LEGIT_SEARCH_BOT_RX = /\b(googlebot|bingbot|duckduckbot|applebot|slurp|yandexbot|baiduspider|facebookexternalhit|twitterbot|linkedinbot|whatsapp)\b/i;
const ABUSIVE_SCRAPER_UA_RX = /\b(sqlmap|nikto|masscan|zgrab|nuclei|gobuster|dirbuster|acunetix|nessus|scrapy|python-urllib\/[12]|go-http-client\/1\.1\s*$)\b/i;

export async function evaluateBehavioralRisk(req, {
  surface = "general",
  actorId = "",
  isMutation = false,
  extraSignals = {}
} = {}) {
  const now = Date.now();
  const ip = getClientIp(req);
  const ua = String(getHeader(req, "user-agent") || "");
  const acceptLang = String(getHeader(req, "accept-language") || "");
  const subjectKey = actorId ? `user:${actorId}` : `ip:${ip}`;

  // Allow legitimate search crawlers on read-only public surfaces
  if (!isMutation && LEGIT_SEARCH_BOT_RX.test(ua)) {
    return { level: 1, score: 0, action: "allow", turnstileRequired: false, reasons: ["legit_crawler"] };
  }

  if (memRiskState.size >= MAX_MEM_RISK) memRiskState.clear();
  let state = memRiskState.get(subjectKey);
  if (!state || now - state.windowStart > 10 * 60_000) {
    state = {
      windowStart: now,
      hits: 0,
      lastHitAt: 0,
      rapidBursts: 0,
      surfaceCounts: {},
      accountCreations: 0,
      rewardClaims: 0,
      blockedUntil: 0
    };
  }

  if (state.blockedUntil > now) {
    return {
      level: 4,
      score: 95,
      action: "block_temp",
      turnstileRequired: true,
      retryAfterSec: Math.ceil((state.blockedUntil - now) / 1000),
      reasons: ["active_cooldown_block"]
    };
  }

  const isHeadlessLike = !acceptLang || /headlesschrome|phantomjs|puppeteer|playwright|selenium/i.test(ua);
  const deltaMs = state.lastHitAt ? now - state.lastHitAt : 9999;
  state.hits += 1;
  state.lastHitAt = now;
  state.surfaceCounts[surface] = (state.surfaceCounts[surface] || 0) + 1;
  if (deltaMs < (isHeadlessLike ? 180 : 60)) state.rapidBursts += 1;
  if (extraSignals.accountCreation) state.accountCreations += 1;
  if (extraSignals.rewardClaim) state.rewardClaims += 1;

  let score = 0;
  const reasons = [];

  if (ABUSIVE_SCRAPER_UA_RX.test(ua)) {
    score += 70;
    reasons.push("known_scanner_ua");
  }
  if (!ua && isMutation) {
    score += 25;
    reasons.push("empty_ua_on_mutation");
  }
  if (isMutation && !acceptLang && /headlesschrome|phantomjs/i.test(ua)) {
    score += 25;
    reasons.push("headless_mutation_without_locale");
  }
  const burstThreshold = isHeadlessLike ? 10 : 28;
  if (state.rapidBursts >= burstThreshold) {
    score += Math.min(45, (state.rapidBursts - burstThreshold + 10) * 3);
    reasons.push("sub_180ms_automated_burst");
  }
  const catalogLimit = isHeadlessLike ? 45 : 220;
  if (surface === "catalog_scrape" && state.surfaceCounts[surface] > catalogLimit) {
    score += isHeadlessLike ? 45 : 35;
    reasons.push("excessive_catalog_harvest");
  }
  if (state.accountCreations >= 4) {
    score += 55;
    reasons.push("mass_account_creation");
  }
  if (state.rewardClaims >= 6) {
    score += 45;
    reasons.push("repetitive_reward_claims");
  }
  if (extraSignals.duplicatePaymentAttempt) {
    score += 40;
    reasons.push("duplicate_payment_burst");
  }
  if (extraSignals.multiDeviceAnomaly) {
    score += 25;
    reasons.push("multi_device_anomaly");
  }

  score = Math.min(100, score);
  let level = 1;
  let action = "allow";
  let turnstileRequired = false;

  if (score >= 85) {
    level = 4;
    action = "block_temp";
    turnstileRequired = true;
    // Temporary cooldown (10 min), NEVER permanent auto-ban on heuristic score alone
    state.blockedUntil = now + 10 * 60_000;
  } else if (score >= 60) {
    level = 3;
    action = "challenge";
    turnstileRequired = true;
  } else if (score >= 30) {
    level = 2;
    action = "throttle";
  }

  memRiskState.set(subjectKey, state);

  if (level >= 3) {
    await recordFraudAnomaly({
      subject: subjectKey,
      ip,
      surface,
      level,
      score,
      reasons,
      ua: ua.slice(0, 120)
    }).catch(() => {});
  }

  return {
    level,
    score,
    action,
    turnstileRequired,
    retryAfterSec: state.blockedUntil > now ? Math.ceil((state.blockedUntil - now) / 1000) : 30,
    reasons
  };
}

export async function recordFraudAnomaly({ subject, ip, surface, level, score, reasons = [], detail = "", ua = "" }) {
  const list = (await storeGet(KEY_FRAUD_EVENTS, [])) || [];
  const arr = Array.isArray(list) ? list : [];
  const entry = {
    id: `frd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    subject: String(subject || "unknown"),
    ip: String(ip || "unknown"),
    surface: String(surface || "api"),
    level: Number(level) || 2,
    score: Number(score) || 50,
    reasons,
    detail: String(detail || "").slice(0, 180),
    ua: String(ua || "").slice(0, 120),
    reviewStatus: "pending_human_review",
    ts: Date.now()
  };
  arr.unshift(entry);
  await storeSet(KEY_FRAUD_EVENTS, arr.slice(0, 150));
  if (level >= 4) {
    await appendAuditLog({
      action: "fraud_risk_level_4_temp_block",
      actor: ip || subject,
      target: surface,
      detail: `score=${score} reasons=${reasons.join(",")}`,
      severity: "warn"
    }).catch(() => {});
  }
  return entry;
}

export function resetInMemorySecurityStateForTests() {
  memTurnstileUsed.clear();
  memRiskState.clear();
}
