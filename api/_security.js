import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";

const RATE_BUCKETS = new Map();
const MAX_RATE_KEYS = 5000;
const TOKEN_ISSUER = "kibangoutv";
const KNOWN_INSECURE_SECRETS = new Set([
  "kibangoutv-vuma-prj_eing5ufmgye87uuuqb0dpbax92ej",
  "kibangouadmin#2026",
  "changeme",
  "secret",
  "default"
]);

let ephemeralDevSecret = null;

export function isProductionEnv() {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.RENDER === "true" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.CF_PAGES === "1"
  );
}

/**
 * Retourne le secret HMAC serveur sans jamais utiliser de valeur statique codée en dur.
 * Échoue de manière fermée en production si AUTH_SECRET est absent ou compromis.
 */
export function getAuthSecret() {
  const raw = String(
    process.env.AUTH_SECRET ||
    process.env.SESSION_SECRET ||
    process.env.JWT_SECRET ||
    ""
  ).trim();

  const normalized = raw.toLowerCase();
  if (raw && !KNOWN_INSECURE_SECRETS.has(normalized)) {
    if (isProductionEnv() && raw.length < 32) {
      throw new Error("AUTH_SECRET doit contenir au moins 32 caractères en production.");
    }
    return crypto.createHash("sha256").update(raw).digest("hex");
  }

  if (isProductionEnv()) {
    throw new Error("AUTH_SECRET manquant ou non sécurisé en production.");
  }

  if (!ephemeralDevSecret) {
    ephemeralDevSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralDevSecret;
}

export function getAdminKey() {
  const key = String(process.env.ADMIN_KEY || "").trim();
  if (!key || KNOWN_INSECURE_SECRETS.has(key.toLowerCase())) {
    return "";
  }
  return key;
}

export function constantTimeEqual(aStr, bStr) {
  const a = Buffer.from(String(aStr || ""), "utf8");
  const b = Buffer.from(String(bStr || ""), "utf8");
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function decodeBase32(str) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function verifyTotp(secretBase32, code, windowSteps = 1) {
  const cleanCode = String(code || "").trim().replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const key = decodeBase32(secretBase32);
  if (key.length < 10) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step + delta));
    const hmac = crypto.createHmac("sha1", key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const bin =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    const otp = String(bin % 1000000).padStart(6, "0");
    if (constantTimeEqual(otp, cleanCode)) return true;
  }
  return false;
}

export function isAdminMfaRequired() {
  return Boolean(String(process.env.ADMIN_TOTP_SECRET || "").trim());
}

export function verifyAdminCredentials({ key, totpCode = "" } = {}) {
  const expected = getAdminKey();
  if (!expected) {
    return { ok: false, status: 503, error: "ADMIN_KEY non configuré sur le serveur." };
  }
  if (!constantTimeEqual(key, expected)) {
    return { ok: false, status: 401, error: "Clé administrateur incorrecte." };
  }
  const totpSecret = String(process.env.ADMIN_TOTP_SECRET || "").trim();
  if (totpSecret) {
    if (!String(totpCode || "").trim()) {
      return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (TOTP) requis." };
    }
    if (!verifyTotp(totpSecret, totpCode)) {
      return { ok: false, status: 401, mfaRequired: true, error: "Code MFA (TOTP) invalide." };
    }
  }
  return { ok: true };
}

/**
 * Signe un payload JSON en jeton HMAC-SHA256 compact avec émetteur et audience explicites.
 */
export function signHmacToken(payloadObj, { aud = "kibangoutv-app" } = {}) {
  const full = {
    iss: TOKEN_ISSUER,
    aud: payloadObj?.aud || aud,
    iat: Math.floor(Date.now() / 1000),
    ...payloadObj
  };
  const payload = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", getAuthSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

/**
 * Vérifie un jeton HMAC-SHA256 en temps constant, son expiration, son émetteur et son audience.
 */
export function verifyHmacToken(token, { expectedAud = null, allowLegacyNoAud = true } = {}) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  let secret;
  try {
    secret = getAuthSecret();
  } catch {
    return null;
  }
  const expected = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.exp && Date.now() > Number(parsed.exp) * 1000) return null;
    if (parsed.iss && parsed.iss !== TOKEN_ISSUER) return null;
    if (expectedAud) {
      if (parsed.aud) {
        if (parsed.aud !== expectedAud) return null;
      } else if (!allowLegacyNoAud || expectedAud === "kibangoutv-admin") {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getHeader(req, name) {
  if (!req?.headers) return "";
  if (typeof req.headers.get === "function") return req.headers.get(name) || "";
  return String(req.headers[name.toLowerCase()] || "");
}

export function parseCookies(headerOrReq) {
  const header = typeof headerOrReq === "string" ? headerOrReq : getHeader(headerOrReq, "cookie");
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function getSessionFromRequest(req, cookieName = "kibangou_session") {
  const cookies = parseCookies(req);
  const bearer = getHeader(req, "authorization").replace(/^Bearer\s+/i, "").trim();
  const raw = cookies[cookieName] || bearer;
  return verifyHmacToken(raw, { expectedAud: "kibangoutv-app", allowLegacyNoAud: true });
}

export function isAdminRequest(req, { allowSessionEmail = false } = {}) {
  const cookies = parseCookies(req);
  const adminTok = verifyHmacToken(cookies["kibangou_admin"], {
    expectedAud: "kibangoutv-admin",
    allowLegacyNoAud: false
  });
  if (adminTok && adminTok.role) {
    return true;
  }

  const adminEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (allowSessionEmail && adminEmail && !isProductionEnv()) {
    const sess = getSessionFromRequest(req);
    if (sess && String(sess.email || "").toLowerCase() === adminEmail) {
      return true;
    }
  }

  const internalKey = getHeader(req, "x-internal-key");
  const expectedKey = getAdminKey();
  if (internalKey && expectedKey && constantTimeEqual(internalKey, expectedKey)) {
    return true;
  }
  return false;
}

export function getUserRoles(uRec, { isAdminCookie = false } = {}) {
  const roles = new Set();
  if (!uRec || !uRec.email) {
    roles.add("visitor");
    if (isAdminCookie) {
      roles.add("admin");
      roles.add("superadmin");
    }
    return roles;
  }
  roles.add("user");
  const now = Date.now();
  const tier = String(uRec.activePlanTier || "").toLowerCase();
  const ownNoAds = Number(uRec.noAdsVipUntil || 0);
  const ownAdult = Number(uRec.adultVipUntil || 0);
  if (ownNoAds > now) {
    if (tier === "pro") roles.add("pro");
    else {
      roles.add("pro");
      roles.add("vip");
    }
  }
  if (ownAdult > now) roles.add("adult_verified");
  const explicitRole = String(uRec.role || "").toLowerCase();
  if (explicitRole === "moderator") roles.add("moderator");
  if (explicitRole === "admin") {
    roles.add("moderator");
    roles.add("admin");
  }
  if (explicitRole === "superadmin" || isAdminCookie) {
    roles.add("moderator");
    roles.add("admin");
    roles.add("superadmin");
  }
  const adminEmail = String(process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (adminEmail && String(uRec.email || "").toLowerCase() === adminEmail) {
    roles.add("moderator");
    roles.add("admin");
    roles.add("superadmin");
  }
  return roles;
}

export function hasRole(rolesSet, requiredRole) {
  return Boolean(rolesSet && typeof rolesSet.has === "function" && rolesSet.has(requiredRole));
}

export function getClientIp(req) {
  const cfIp = getHeader(req, "cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const fwd = getHeader(req, "x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return getHeader(req, "x-real-ip") || req?.socket?.remoteAddress || "unknown";
}

/**
 * Limiteur de débit local en mémoire (L1 / repli hors-ligne).
 */
export function checkRateLimit(req, bucket, maxReq = 30, windowMs = 60_000) {
  const now = Date.now();
  const key = `${bucket}:${getClientIp(req)}`;
  if (RATE_BUCKETS.size > MAX_RATE_KEYS) RATE_BUCKETS.clear();

  let entry = RATE_BUCKETS.get(key);
  if (!entry || now - entry.start >= windowMs) {
    entry = { start: now, count: 0 };
  }
  entry.count += 1;
  RATE_BUCKETS.set(key, entry);

  const remaining = Math.max(0, maxReq - entry.count);
  const retryAfterSec = Math.max(1, Math.ceil((entry.start + windowMs - now) / 1000));
  return { ok: entry.count <= maxReq, remaining, retryAfterSec };
}

/**
 * Limiteur de débit distribué via Upstash Redis (pipeline atomique INCR + PEXPIRE)
 * avec repli sûr vers la mémoire locale si Redis est absent ou indisponible.
 */
export async function checkRateLimitAsync(req, bucket, maxReq = 30, windowMs = 60_000, subjectKey = "") {
  const localCheck = checkRateLimit(req, `${bucket}${subjectKey ? ":" + subjectKey : ""}`, maxReq, windowMs);
  const redisUrl = String(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").replace(/\/+$/, "");
  const redisToken = String(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "");
  if (!redisUrl || !redisToken) {
    return localCheck;
  }

  const idPart = subjectKey ? `${getClientIp(req)}:${subjectKey}` : getClientIp(req);
  const rlKey = `rl:${bucket}:${idPart}`;
  try {
    const res = await fetch(`${redisUrl}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${redisToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify([
        ["INCR", rlKey],
        ["PEXPIRE", rlKey, String(windowMs), "NX"]
      ]),
      signal: AbortSignal.timeout(1200)
    });
    if (!res.ok) return localCheck;
    const data = await res.json();
    const count = Number(data?.[0]?.result ?? 0);
    if (!Number.isFinite(count) || count <= 0) return localCheck;
    return {
      ok: count <= maxReq,
      remaining: Math.max(0, maxReq - count),
      retryAfterSec: Math.max(1, Math.ceil(windowMs / 1000))
    };
  } catch {
    return localCheck;
  }
}

export function isAllowedOriginValue(originStr, hostHeader = "") {
  if (!originStr) return false;
  try {
    const u = new URL(originStr);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (h === "kibangoutv.online" || h === "www.kibangoutv.online" || h.endsWith(".kibangoutv.online")) return true;
    if (h === "kibangoutv.vercel.app" || (h.endsWith(".vercel.app") && h.startsWith("kibangoutv"))) return true;
    if (h.endsWith(".pages.dev") && h.includes("kibangou")) return true;
    if (h.endsWith(".onrender.com") && h.includes("kibangou")) return true;
    if ((h === "localhost" || h === "127.0.0.1") && !isProductionEnv()) return true;
    if (h === "127.0.0.1" && hostHeader && hostHeader.startsWith("127.0.0.1:")) return true;
    return false;
  } catch {
    return false;
  }
}

export function getTrustedOrigin(req) {
  const configured = String(process.env.APP_URL || "https://kibangoutv.online").replace(/\/+$/, "");
  const fwdProto = getHeader(req, "x-forwarded-proto").split(",")[0].trim().toLowerCase();
  const rawHost = getHeader(req, "x-forwarded-host") || getHeader(req, "host");
  const cleanHost = rawHost.split(",")[0].trim();
  if (cleanHost) {
    const proto = fwdProto === "http" ? "http" : "https";
    const candidate = `${proto}://${cleanHost}`;
    if (isAllowedOriginValue(candidate, cleanHost)) {
      return candidate;
    }
  }
  return configured;
}

export function isAllowedAdminOriginValue(originStr, hostHeader = "") {
  if (!originStr) return false;
  try {
    const u = new URL(originStr);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    const customHosts = String(process.env.ADMIN_ALLOWED_HOSTS || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (customHosts.includes(h)) return true;
    if (
      h === "admin.kibangoutv.online" ||
      h === "kibangoumboungoujustesatisfait0647307010002.kibangoutv.online"
    ) {
      return true;
    }
    if (h.endsWith(".pages.dev") && h.includes("kibangou-admin")) return true;
    if ((h === "localhost" || h === "127.0.0.1") && !isProductionEnv()) return true;
    if (h === "127.0.0.1" && hostHeader && hostHeader.startsWith("127.0.0.1:")) return true;
    return false;
  } catch {
    return false;
  }
}

export function buildCorsHeaders(req, methods = "GET, POST, OPTIONS") {
  const origin = getHeader(req, "origin");
  const host = getHeader(req, "host");
  const allowed = isAllowedOriginValue(origin, host) ? origin : "https://kibangoutv.online";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Proxy-Headers, X-Requested-With, X-Installation-Token, X-Device-Id, X-Internal-Key, X-Admin-Totp, X-CSRF-Token, X-Confirm-Critical, CF-Turnstile-Response",
    "Access-Control-Allow-Credentials": "true"
  };
}

export function buildAdminCorsHeaders(req, methods = "GET, POST, DELETE, OPTIONS") {
  const origin = getHeader(req, "origin");
  const host = getHeader(req, "host");
  const defaultAdminOrigin = String(
    process.env.ADMIN_APP_URL || "https://kibangoumboungoujustesatisfait0647307010002.kibangoutv.online"
  ).replace(/\/+$/, "");
  const allowed = isAllowedAdminOriginValue(origin, host)
    ? origin
    : (!isProductionEnv() && isAllowedOriginValue(origin, host) ? origin : defaultAdminOrigin);
  return {
    "Access-Control-Allow-Origin": allowed,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, X-Internal-Key, X-Admin-Totp, X-CSRF-Token, X-Confirm-Critical, CF-Turnstile-Response",
    "Access-Control-Allow-Credentials": "true"
  };
}

export function sanitizeErrorForClient(err, fallbackMsg = "Une erreur interne est survenue.") {
  if (isProductionEnv()) {
    return fallbackMsg;
  }
  return String(err?.message || err || fallbackMsg).slice(0, 180);
}

/**
 * Bloque le hotlinking inter-sites tout en autorisant les requêtes natives (WebView, vidéo).
 */
export function isTrustedAppRequest(req) {
  const host = getHeader(req, "host");
  const origin = getHeader(req, "origin");
  const referer = getHeader(req, "referer");
  if (origin && !isAllowedOriginValue(origin, host)) return false;
  if (referer && !isAllowedOriginValue(referer, host)) return false;

  const fetchSite = getHeader(req, "sec-fetch-site").toLowerCase();
  if (fetchSite === "cross-site") {
    const originTrusted = Boolean(origin && isAllowedOriginValue(origin, host));
    const refererTrusted = Boolean(referer && isAllowedOriginValue(referer, host));
    if (!originTrusted && !refererTrusted) return false;
  }

  return true;
}

/**
 * Détecte toute adresse IPv4 ou IPv6 privée, loopback, link-local, CGNAT ou réservée (anti-SSRF).
 */
export function isBlockedIpAddress(rawIp) {
  let ip = String(rawIp || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);

  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (tail.includes(".")) {
      ip = tail;
    } else {
      const hexParts = tail.split(":");
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          ip = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        }
      }
    }
  }

  const family = net.isIP(ip);
  if (family === 4) {
    const octets = ip.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // Loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local / Cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && octets[2] === 2) return true; // TEST-NET-1
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark
    if (a >= 224) return true; // Multicast & Reserved
    return false;
  }

  if (family === 6) {
    if (ip === "::" || ip === "::1") return true;
    if (/^(fe[89ab]|fc|fd|ff)/.test(ip)) return true; // link-local, ULA, multicast
    if (ip.startsWith("100::")) return true; // discard
    if (ip.startsWith("2001:db8:")) return true; // documentation
    return false;
  }

  return true;
}

export function isBlockedHostname(hostname) {
  const h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h === "localhost.localdomain" ||
    h === "metadata" ||
    h === "metadata.google.internal" ||
    h === "metadata.goog" ||
    h === "instance-data" ||
    h.endsWith(".local") ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (net.isIP(h)) return isBlockedIpAddress(h);
  // Bloque les IPs décimales ou hexadécimales sans point (ex: 2130706433, 0x7f000001)
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
  return false;
}

export function validatePublicUrlSync(rawUrl) {
  let target = String(rawUrl || "").trim();
  if (!target) return null;
  if (target.startsWith("//")) {
    target = "https:" + target;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !/^https?:\/\//i.test(target)) {
    return null;
  } else if (!/^https?:\/\//i.test(target)) {
    target = "https://" + target.replace(/^\/+/, "");
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isBlockedHostname(parsed.hostname)) return null;
  return parsed.href;
}

export async function validatePublicUrlAsync(rawUrl) {
  const safeHref = validatePublicUrlSync(rawUrl);
  if (!safeHref) return null;
  const u = new URL(safeHref);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    return isBlockedIpAddress(host) ? null : safeHref;
  }
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!Array.isArray(records) || records.length === 0) return null;
    for (const rec of records) {
      if (!rec?.address || isBlockedIpAddress(rec.address)) return null;
    }
    return safeHref;
  } catch {
    return null;
  }
}

export async function safePublicFetch(rawUrl, init = {}, maxRedirects = 4) {
  let current = await validatePublicUrlAsync(rawUrl);
  if (!current) {
    throw new Error("URL externe bloquée par la protection SSRF.");
  }

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(current, {
      ...init,
      redirect: "manual"
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      try { await res.body?.cancel(); } catch {}
      if (!loc || hop === maxRedirects) {
        return res;
      }
      const nextUrl = new URL(loc, current).href;
      const validNext = await validatePublicUrlAsync(nextUrl);
      if (!validNext) {
        throw new Error("Redirection vers une cible interne bloquée (SSRF).");
      }
      current = validNext;
      continue;
    }
    try {
      Object.defineProperty(res, "url", { value: current, configurable: true });
    } catch {}
    return res;
  }
  throw new Error("Trop de redirections.");
}

function getStreamCipherKey() {
  return crypto.createHash("sha256").update(`stream-seal:${getAuthSecret()}`).digest();
}

export function sealOpaqueStreamUrl(targetUrl, { headers = null, ttlSec = 18000 } = {}) {
  const cleanUrl = String(targetUrl || "").trim();
  if (!cleanUrl) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getStreamCipherKey(), iv);
  const payload = JSON.stringify({
    u: cleanUrl,
    ...(headers && typeof headers === "object" ? { h: headers } : {}),
    e: Math.floor(Date.now() / 1000) + Math.max(60, Number(ttlSec) || 18000)
  });
  const enc = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64url");
}

export function unsealOpaqueStreamUrl(token) {
  const raw = String(token || "").trim();
  if (!raw || raw.length < 38) return null;
  try {
    const buf = Buffer.from(raw, "base64url");
    if (buf.length <= 28) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", getStreamCipherKey(), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(json);
    if (!parsed?.u || typeof parsed.u !== "string") return null;
    if (parsed.e && Math.floor(Date.now() / 1000) > Number(parsed.e)) return null;
    return {
      url: parsed.u,
      headers: parsed.h && typeof parsed.h === "object" ? parsed.h : {}
    };
  } catch {
    return null;
  }
}

