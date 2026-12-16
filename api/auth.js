import crypto from "node:crypto";
import {
  KEY_LEDGER,
  KEY_SYNC,
  KEY_USERS,
  appendAuditLog,
  getActivePromoConfig,
  getActiveSharedAccessForMember,
  getDynamicPlansList,
  getDynamicPlansMap,
  getSyncByEmail,
  getUserByEmail,
  getUserSubscriptionTier,
  isPersistentStoreConfigured,
  makeReferralCodeForEmail,
  recordReferralSignup,
  resolvePlanById,
  saveSyncByEmail,
  saveUserByEmail,
  storeGet,
  storeSet
} from "./_store.js";
import {
  buildCorsHeaders,
  checkRateLimitAsync,
  getClientIp,
  getTrustedOrigin,
  getUserRoles,
  signHmacToken,
  verifyHmacToken
} from "./_security.js";
import {
  KEY_REVOKED_TOKENS,
  evaluateBehavioralRisk,
  verifyTurnstileServerSide
} from "./_antibot_fraud.js";

const COOKIE_NAME = "kibangou_session";
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 jours
const RESET_TTL_MS = 15 * 60 * 1000;
const LOGIN_FAIL_MAX = 5;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;

function getMaxScreens(uRec, sharedAccess = null) {
  const tierInfo = getUserSubscriptionTier(uRec, sharedAccess);
  return Math.max(1, Number(tierInfo.maxScreens) || 1);
}

function signToken(payloadObj, opts = {}) {
  return signHmacToken(payloadObj, { aud: "kibangoutv-app", ...opts });
}

function verifyToken(token, opts = {}) {
  return verifyHmacToken(token, { expectedAud: "kibangoutv-app", allowLegacyNoAud: true, ...opts });
}

function summarizeUserAgent(ua = "") {
  const s = String(ua || "");
  let os = "Navigateur";
  if (/android/i.test(s)) os = "Android";
  else if (/iphone|ipad|ios/i.test(s)) os = "iOS";
  else if (/windows/i.test(s)) os = "Windows PC";
  else if (/mac os|macintosh/i.test(s)) os = "Mac";
  else if (/smart-?tv|tizen|webos|bravia/i.test(s)) os = "Smart TV";
  let br = "Web";
  if (/edg\//i.test(s)) br = "Edge";
  else if (/chrome|crios/i.test(s)) br = "Chrome";
  else if (/firefox/i.test(s)) br = "Firefox";
  else if (/safari/i.test(s)) br = "Safari";
  return `${os} · ${br}`;
}

function registerUserSession(uRec, sid, sharedAccess = null, ua = "", profileInfo = null) {
  const max = getMaxScreens(uRec, sharedAccess);
  const list = Array.isArray(uRec.activeSessions) ? uRec.activeSessions.filter(Boolean) : [];
  const next = list.filter((id) => id !== sid);
  next.push(sid);
  uRec.activeSessions = next.slice(-max);
  uRec.sessionMeta = uRec.sessionMeta && typeof uRec.sessionMeta === "object" ? uRec.sessionMeta : {};
  const prevMeta = uRec.sessionMeta[sid] || {};
  uRec.sessionMeta[sid] = {
    sid,
    label: summarizeUserAgent(ua),
    lastSeenAt: Date.now(),
    profileId: profileInfo?.profileId ?? prevMeta.profileId ?? null,
    profileName: profileInfo?.profileName ?? prevMeta.profileName ?? null,
    profileIsKids: profileInfo?.profileIsKids ?? prevMeta.profileIsKids ?? false
  };
  const validSet = new Set(uRec.activeSessions);
  for (const k of Object.keys(uRec.sessionMeta)) {
    if (!validSet.has(k)) delete uRec.sessionMeta[k];
  }
  return uRec.activeSessions;
}

async function applySignupPromoIfEligible(uRec) {
  if (!uRec || uRec.promoGranted) return uRec;
  try {
    const promo = await getActivePromoConfig();
    if (!promo?.isLiveNow) return uRec;
    const plansMap = await getDynamicPlansMap();
    const plan = resolvePlanById(plansMap, promo.planId);
    if (!plan) return uRec;
    const days = Math.max(1, Number(promo.promoDurationDays) || Number(plan.days) || 7);
    const until = Date.now() + days * 86400000;
    const feats = Array.isArray(plan.features) ? [...plan.features] : ["no_ads", "hd_4k", "multi_profile", "watch_party"];
    if (plan.type === "adult_vip" || feats.includes("adult_pro")) {
      uRec.adultVipUntil = Math.max(Number(uRec.adultVipUntil || 0), until);
    }
    if (plan.type !== "adult_vip" || feats.includes("no_ads")) {
      uRec.noAdsVipUntil = Math.max(Number(uRec.noAdsVipUntil || 0), until);
    }
    uRec.activePlanUntil = until;
    uRec.activePlanId = plan.id;
    uRec.activePlanTier = plan.tier || (plan.type === "pro_vip" ? "pro" : (plan.type === "adult_vip" ? "adult_vip" : "vip"));
    uRec.activePlanName = `${plan.name} (Promo)`;
    uRec.activePlanDays = days;
    uRec.planFeatures = Array.from(new Set(feats));
    uRec.planMaxScreens = Math.max(2, Number(plan.maxScreens) || (uRec.activePlanTier === "vip" ? 4 : 2));
    uRec.promoGranted = promo.label || `Promo ${days}j`;
  } catch {}
  return uRec;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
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

function buildSessionCookie(token, isHttps) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_TTL_SEC}`
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

function buildClearCookie(isHttps) {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

async function loadUsers() {
  return (await storeGet(KEY_USERS, {})) || {};
}

async function saveUsers(users) {
  await storeSet(KEY_USERS, users);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  const raw = String(storedHash || "");
  if (raw.startsWith("scrypt$")) {
    const [, salt, keyHex] = raw.split("$");
    if (!salt || !keyHex) return false;
    const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
    const keyBuf = Buffer.from(keyHex, "hex");
    return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
  }
  const [salt, keyHex] = raw.split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
}

function makeReferralCode(email) {
  return makeReferralCodeForEmail(email);
}

function applyReferralReward(users, newEmail, refCode) {
  const cleanRef = String(refCode || "").trim().toUpperCase();
  if (!cleanRef) return null;
  const sponsor = Object.values(users).find((u) => u && (u.referralCode || makeReferralCode(u.email)) === cleanRef);
  if (!sponsor || String(sponsor.email || "").toLowerCase() === newEmail) return null;
  sponsor.referralCode = sponsor.referralCode || makeReferralCode(sponsor.email);
  sponsor.referralCount = (sponsor.referralCount || 0) + 1;
  sponsor.adFreeUntil = Math.max(Date.now(), sponsor.adFreeUntil || 0) + 86400000;
  return String(sponsor.email).toLowerCase();
}

function getOrigin(request) {
  return getTrustedOrigin(request);
}

const ALLOWED_BILLING_CURRENCIES = new Set(["XAF", "XOF", "CDF", "USD", "EUR", "NGN", "GHS", "KES", "UGX", "TZS", "RWF"]);

function sanitizeBillingPaymentAccount(raw) {
  if (!raw || typeof raw !== "object") return null;
  const phone = String(raw.phone || "").replace(/[^\d+]/g, "").slice(0, 20);
  const network = String(raw.network || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 24);
  if (!phone && !network) return null;
  const countryRaw = String(raw.country || "CG").trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
  const currencyRaw = String(raw.currency || "XAF").trim().toUpperCase();
  return {
    country: countryRaw.length === 2 ? countryRaw : "CG",
    network,
    networkName: String(raw.networkName || network || "").trim().slice(0, 50),
    phone,
    fullName: String(raw.fullName || "").trim().slice(0, 80),
    currency: ALLOWED_BILLING_CURRENCIES.has(currencyRaw) ? currencyRaw : "XAF",
    updatedAt: Number(raw.updatedAt || Date.now())
  };
}

function normalizeBillingPrefs(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const ar = src.autoRenew && typeof src.autoRenew === "object" ? src.autoRenew : {};
  const notif = src.notifications && typeof src.notifications === "object" ? src.notifications : {};
  const reminderDays = Number(ar.notifyBeforeDays);
  return {
    paymentAccount: sanitizeBillingPaymentAccount(src.paymentAccount),
    autoRenew: {
      enabled: Boolean(ar.enabled),
      planId: String(ar.planId || "pro_1m").trim().slice(0, 40) || "pro_1m",
      includeAdult: Boolean(ar.includeAdult),
      notifyBeforeDays: [1, 3, 7].includes(reminderDays) ? reminderDays : 3,
      updatedAt: Number(ar.updatedAt || 0)
    },
    notifications: {
      renewalReminder: notif.renewalReminder !== false,
      receiptEmail: notif.receiptEmail !== false,
      promoAlerts: Boolean(notif.promoAlerts)
    }
  };
}

function buildPublicUser(email, uRec, baseMeta = {}, sharedAccess = null) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const tierInfo = getUserSubscriptionTier(uRec, sharedAccess);
  return {
    email: cleanEmail,
    name: baseMeta.name || uRec.name || cleanEmail.split("@")[0],
    picture: baseMeta.picture || uRec.picture || "",
    provider: baseMeta.provider || uRec.provider || "email",
    referralCode: uRec.referralCode || makeReferralCode(cleanEmail),
    referralCount: uRec.referralCount || 0,
    adFreeUntil: uRec.adFreeUntil || 0,
    adultVipUntil: tierInfo.effectiveAdultVipUntil,
    noAdsVipUntil: tierInfo.effectiveNoAdsVipUntil,
    ownNoAdsVipUntil: uRec.noAdsVipUntil || 0,
    subscriptionTier: tierInfo.tier,
    subscriptionLabel: tierInfo.tierLabel,
    activePlanTier: uRec.activePlanTier || "",
    activePlanName: tierInfo.activePlanName,
    planFeatures: tierInfo.features,
    maxScreens: tierInfo.maxScreens,
    maxProfiles: tierInfo.maxProfiles || 1,
    promoGranted: uRec.promoGranted || null,
    canShare: tierInfo.canShare,
    roles: Array.from(getUserRoles(uRec)),
    hasAdultPin: Boolean(uRec.adultParental?.pin),
    adultPinEnabled: uRec.adultParental ? uRec.adultParental.enabled !== false : true,
    billingPrefs: normalizeBillingPrefs(uRec.billingPrefs),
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

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: buildCorsHeaders(request, "GET, POST, OPTIONS") });
}

export async function GET(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || (url.pathname.includes("google/callback") ? "google_callback" : "me");
  const origin = getOrigin(request);
  const isHttps = origin.startsWith("https://");
  const googleClientId = process.env.GOOGLE_CLIENT_ID || "";
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  const redirectUri = `${origin}/api/auth/google/callback`;

  if (action === "config") {
    return Response.json(
      {
        googleEnabled: Boolean(googleClientId && googleClientSecret),
        redirectUri,
        turnstileSiteKey: String(process.env.TURNSTILE_SITE_KEY || "").trim()
      },
      { headers: cors }
    );
  }

  if (action === "profiles") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) {
      return Response.json({ error: "Non authentifié." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const email = String(tok.email).toLowerCase();
    const rawProfiles = await storeGet(`kibangou_profiles_${email}`, []);
    const profiles = (Array.isArray(rawProfiles) ? rawProfiles : []).map((p) => ({
      ...p,
      hasPin: Boolean(p?.pin),
      pin: p?.pin ? true : null
    }));
    return Response.json(
      { profiles },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "sync_get") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) {
      return Response.json({ error: "Non authentifié." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const email = String(tok.email).toLowerCase();
    const data = await getSyncByEmail(email);
    return Response.json({ ok: true, sync: data }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "devices_list") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) {
      return Response.json({ error: "Non authentifié." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const email = String(tok.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email] || {};
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    const maxDevices = getMaxScreens(uRec, sharedAccess);
    const sids = Array.isArray(uRec.activeSessions) ? uRec.activeSessions : [];
    const meta = uRec.sessionMeta || {};
    const devices = sids.map((sid, idx) => ({
      sid,
      label: meta[sid]?.label || `Appareil #${idx + 1}`,
      lastSeenAt: meta[sid]?.lastSeenAt || uRec.lastSeen || Date.now(),
      isCurrent: Boolean(tok.sid && tok.sid === sid),
      profileId: meta[sid]?.profileId || null,
      profileName: meta[sid]?.profileName || null,
      profileIsKids: Boolean(meta[sid]?.profileIsKids)
    }));
    return Response.json(
      { ok: true, maxDevices, currentSid: tok.sid || "", devices },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "billing_info") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) {
      return Response.json({ error: "Non authentifié." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const email = String(tok.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email] || {};
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    const tierInfo = getUserSubscriptionTier(uRec, sharedAccess);
    const rawLedger = await storeGet(KEY_LEDGER, []);
    const paymentHistory = (Array.isArray(rawLedger) ? rawLedger : [])
      .filter((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const targetEmail = String(entry.email || "").toLowerCase();
        const buyerEmail = String(entry.buyerEmail || "").toLowerCase();
        return targetEmail === email || buyerEmail === email;
      })
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
      .slice(0, 30)
      .map((entry, idx) => ({
        id: entry.id || `tx_${Number(entry.ts || 0)}_${idx}`,
        type: String(entry.type || "subscription"),
        note: String(entry.note || "Abonnement KibangouTV"),
        amountFcfa: Number(entry.amountFcfa || 0),
        currency: String(entry.currency || "XAF"),
        days: Number(entry.days || 0),
        isGift: Boolean(entry.isGift),
        recipientEmail: entry.isGift ? String(entry.email || "") : "",
        ts: Number(entry.ts || 0)
      }));
    const plansList = await getDynamicPlansList(false);
    const promo = await getActivePromoConfig();
    return Response.json(
      {
        ok: true,
        email,
        name: uRec.name || tok.name || email.split("@")[0],
        tier: tierInfo,
        ownNoAdsVipUntil: Number(uRec.noAdsVipUntil || 0),
        ownAdultVipUntil: Number(uRec.adultVipUntil || 0),
        billingPrefs: normalizeBillingPrefs(uRec.billingPrefs),
        paymentHistory,
        plans: plansList,
        promo
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "me") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const rawToken = cookies[COOKIE_NAME] || bearer;
    const session = verifyToken(rawToken);
    if (!session || !session.email) {
      return Response.json({ authenticated: false }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const email = String(session.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email] || {};
    if (uRec.banned) {
      return Response.json({ authenticated: false, banned: true }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const revokedMap = (await storeGet(KEY_REVOKED_TOKENS, {})) || {};
    if (session.sid && revokedMap[session.sid]) {
      return Response.json(
        { authenticated: false, revoked: true },
        { status: 200, headers: { ...cors, "Set-Cookie": buildClearCookie(isHttps), "Cache-Control": "no-store" } }
      );
    }
    if (isPersistentStoreConfigured() && session.sid && Array.isArray(uRec.activeSessions) && !uRec.activeSessions.includes(session.sid)) {
      return Response.json(
        { authenticated: false, evicted: true },
        { status: 200, headers: { ...cors, "Set-Cookie": buildClearCookie(isHttps), "Cache-Control": "no-store" } }
      );
    }
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    const maxScreens = getMaxScreens(uRec, sharedAccess);
    const userObj = buildPublicUser(email, uRec, session, sharedAccess);
    return Response.json(
      {
        authenticated: true,
        activeDevices: Array.isArray(uRec.activeSessions) ? uRec.activeSessions.length : 1,
        maxDevices: maxScreens,
        user: userObj,
        token: rawToken
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "tv_pair_init") {
    const rl = await checkRateLimitAsync(request, "tv_pair_init", 20, 60_000);
    if (!rl.ok) {
      return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: { ...cors, "Retry-After": String(rl.retryAfterSec) } });
    }
    const code = crypto.randomBytes(3).toString("hex").toUpperCase();
    const pairKey = `tv_pair_${code}`;
    await storeSet(pairKey, { status: "pending", createdAt: Date.now() }, 600);
    return Response.json(
      { code, pairUrl: `${origin}/?tv_pair=${code}` },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "tv_pair_status") {
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
    if (!code) return Response.json({ status: "invalid" }, { status: 400, headers: cors });
    const rec = await storeGet(`tv_pair_${code}`, null);
    if (!rec) return Response.json({ status: "expired" }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
    if (rec.status === "linked" && rec.user?.email) {
      const email = String(rec.user.email).toLowerCase();
      const users = await loadUsers();
      const uRec = users[email] || {};
      const sid = crypto.randomBytes(8).toString("hex");
      const sharedAccess = await getActiveSharedAccessForMember(email, users);
      if (users[email]) {
        registerUserSession(users[email], sid, sharedAccess, request.headers.get("user-agent") || "Smart TV");
        await saveUsers(users);
      }
      const userObj = buildPublicUser(email, uRec, rec.user, sharedAccess);
      const sessionToken = signToken({ ...userObj, sid, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC });
      return Response.json(
        { status: "linked", user: userObj, token: sessionToken },
        {
          status: 200,
          headers: {
            ...cors,
            "Set-Cookie": buildSessionCookie(sessionToken, isHttps),
            "Cache-Control": "no-store"
          }
        }
      );
    }
    return Response.json({ status: rec.status || "pending" }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "google") {
    if (!googleClientId || !googleClientSecret) {
      return Response.redirect(`${origin}/?auth_error=google_not_configured`, 302);
    }
    const refParam = (url.searchParams.get("ref") || "").trim().toUpperCase();
    const state = signToken({
      nonce: crypto.randomBytes(12).toString("hex"),
      ref: refParam,
      exp: Math.floor(Date.now() / 1000) + 600
    });
    const googleUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    googleUrl.searchParams.set("client_id", googleClientId);
    googleUrl.searchParams.set("redirect_uri", redirectUri);
    googleUrl.searchParams.set("response_type", "code");
    googleUrl.searchParams.set("scope", "openid email profile");
    googleUrl.searchParams.set("access_type", "online");
    googleUrl.searchParams.set("prompt", "select_account");
    googleUrl.searchParams.set("state", state);
    return Response.redirect(googleUrl.toString(), 302);
  }

  if (action === "google_callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const err = url.searchParams.get("error");
    const stateObj = verifyToken(state);
    if (err || !code || !stateObj) {
      return Response.redirect(`${origin}/?auth_error=${encodeURIComponent(err || "invalid_state")}`, 302);
    }
    if (!googleClientId || !googleClientSecret) {
      return Response.redirect(`${origin}/?auth_error=google_not_configured`, 302);
    }

    try {
      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: googleClientId,
          client_secret: googleClientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code"
        })
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok || !tokenData.access_token) {
        return Response.redirect(`${origin}/?auth_error=google_token_failed`, 302);
      }

      const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` }
      });
      const profile = await userRes.json();
      if (!userRes.ok || !profile.email) {
        return Response.redirect(`${origin}/?auth_error=google_profile_failed`, 302);
      }

      const sid = crypto.randomBytes(8).toString("hex");
      const users = await loadUsers();
      const gEmail = String(profile.email).toLowerCase();
      if (users[gEmail]?.banned) {
        return Response.redirect(`${origin}/?auth_error=account_suspended`, 302);
      }
      const isNew = !users[gEmail];
      const referredBy = isNew ? applyReferralReward(users, gEmail, stateObj.ref) : (users[gEmail]?.referredBy || null);
      users[gEmail] = {
        ...(users[gEmail] || {}),
        email: gEmail,
        name: profile.name || gEmail.split("@")[0],
        picture: profile.picture || users[gEmail]?.picture || "",
        provider: "google",
        referralCode: users[gEmail]?.referralCode || makeReferralCode(gEmail),
        referredBy,
        createdAt: users[gEmail]?.createdAt || Date.now(),
        lastSeen: Date.now()
      };
      const sharedAccess = await getActiveSharedAccessForMember(gEmail, users);
      if (isNew) {
        await applySignupPromoIfEligible(users[gEmail]);
      }
      registerUserSession(users[gEmail], sid, sharedAccess, request.headers.get("user-agent") || "");
      await saveUsers(users);

      if (isNew && referredBy) {
        await recordReferralSignup({ sponsorEmail: referredBy, newEmail: gEmail, newName: users[gEmail].name });
      }

      const existingProfiles = await storeGet(`kibangou_profiles_${gEmail}`, null);
      if (!Array.isArray(existingProfiles) || existingProfiles.length === 0) {
        await storeSet(`kibangou_profiles_${gEmail}`, [{
          id: "prf_main",
          name: profile.name || gEmail.split("@")[0],
          avatar: "avatar_1",
          isMain: true,
          isKids: false,
          createdAt: Date.now()
        }]);
      }

      const sessionToken = signToken({
        email: gEmail,
        name: profile.name || gEmail.split("@")[0],
        picture: profile.picture || "",
        provider: "google",
        sid,
        exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
      });

      return new Response(null, {
        status: 302,
        headers: {
          Location: `${origin}/?auth_success=google`,
          "Set-Cookie": buildSessionCookie(sessionToken, isHttps)
        }
      });
    } catch {
      return Response.redirect(`${origin}/?auth_error=google_network_error`, 302);
    }
  }

  return Response.json({ error: "Unknown auth action" }, { status: 400, headers: cors });
}

export async function POST(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "login";
  const origin = getOrigin(request);
  const isHttps = origin.startsWith("https://");

  if (action === "logout") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    const session = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (session?.sid) {
      const revokedMap = (await storeGet(KEY_REVOKED_TOKENS, {})) || {};
      revokedMap[session.sid] = Date.now() + 30 * 86400_000;
      await storeSet(KEY_REVOKED_TOKENS, revokedMap);
    }
    if (session?.email && session?.sid) {
      const users = await loadUsers();
      const rec = users[String(session.email).toLowerCase()];
      if (rec && Array.isArray(rec.activeSessions)) {
        rec.activeSessions = rec.activeSessions.filter((id) => id !== session.sid);
        await saveUsers(users);
      }
    }
    return Response.json(
      { ok: true },
      { status: 200, headers: { ...cors, "Set-Cookie": buildClearCookie(isHttps) } }
    );
  }

  if (action === "tv_pair_confirm") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const session = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!session || !session.email) {
      return Response.json({ error: "Connectez-vous d'abord sur votre téléphone pour lier la TV." }, { status: 401, headers: cors });
    }
    const bodyPair = await request.json().catch(() => null);
    const code = String(bodyPair?.code || "").trim().toUpperCase();
    const rec = code ? await storeGet(`tv_pair_${code}`, null) : null;
    if (!rec) {
      return Response.json({ error: "Code TV invalide ou expiré." }, { status: 404, headers: cors });
    }
    const email = String(session.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email] || {};
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    const linkedUser = buildPublicUser(email, uRec, session, sharedAccess);
    await storeSet(`tv_pair_${code}`, { status: "linked", user: linkedUser, ts: Date.now() }, 600);
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  const rlAuth = await checkRateLimitAsync(request, `auth_${action}`, 15, 60_000);
  if (!rlAuth.ok) {
    return Response.json(
      { error: "Trop de tentatives. Réessayez dans une minute." },
      { status: 429, headers: { ...cors, "Retry-After": String(rlAuth.retryAfterSec) } }
    );
  }

  const body = await request.json().catch(() => null);

  if (action === "forgot_password") {
    const rlForgot = await checkRateLimitAsync(request, "auth_forgot_pwd", 5, 300_000);
    if (!rlForgot.ok) {
      return Response.json({ error: "Trop de demandes de récupération. Réessayez plus tard." }, { status: 429, headers: cors });
    }
    if (process.env.TURNSTILE_SECRET) {
      const tsRes = await verifyTurnstileServerSide({
        token: body?.["cf-turnstile-response"] || body?.turnstileToken || "",
        expectedAction: "forgot_password",
        clientIp: getClientIp(request)
      });
      if (!tsRes.ok) {
        return Response.json({ error: tsRes.error, turnstileRequired: true }, { status: 403, headers: cors });
      }
    }
    const emailReq = String(body?.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailReq)) {
      return Response.json({ error: "Adresse e-mail invalide." }, { status: 400, headers: cors });
    }
    const resendKey = String(process.env.RESEND_API_KEY || "").trim();
    const webhookUrl = String(process.env.MAIL_WEBHOOK_URL || "").trim();
    if (!resendKey && !webhookUrl) {
      return Response.json(
        { ok: false, configured: false, error: "Service d'envoi d'e-mail (RESEND_API_KEY) non configuré côté serveur." },
        { status: 503, headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }
    const users = await loadUsers();
    if (users[emailReq] && !users[emailReq].banned) {
      const resetCode = crypto.randomBytes(16).toString("hex");
      const tokenHash = crypto.createHash("sha256").update(resetCode).digest("hex");
      await storeSet(`kib_pwd_reset_${emailReq}`, { hash: tokenHash, exp: Date.now() + RESET_TTL_MS }, 900);
      const resetLink = `${origin}/?reset_token=${encodeURIComponent(resetCode)}&reset_email=${encodeURIComponent(emailReq)}`;
      if (resendKey) {
        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: process.env.MAIL_FROM || "KibangouTV <no-reply@kibangoutv.online>",
            to: [emailReq],
            subject: "Réinitialisation de votre mot de passe KibangouTV",
            html: `<p>Cliquez pour réinitialiser votre mot de passe (valable 15 min) : <a href="${resetLink}">${resetLink}</a></p>`
          })
        }).catch(() => {});
      } else if (webhookUrl) {
        await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to: emailReq, resetLink, ttlMinutes: 15 })
        }).catch(() => {});
      }
      await appendAuditLog({ action: "password_reset_requested", actor: getClientIp(request), target: emailReq, severity: "info" });
    }
    return Response.json(
      { ok: true, message: "Si un compte correspond à cet e-mail, un lien de réinitialisation vient d'être envoyé." },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "reset_password") {
    const emailReq = String(body?.email || "").trim().toLowerCase();
    const tokenIn = String(body?.token || "").trim();
    const newPass = String(body?.newPassword || body?.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailReq) || !tokenIn || newPass.length < 6) {
      return Response.json({ error: "Paramètres de réinitialisation invalides (6 caractères min.)." }, { status: 400, headers: cors });
    }
    const rec = await storeGet(`kib_pwd_reset_${emailReq}`, null);
    const incomingHash = crypto.createHash("sha256").update(tokenIn).digest("hex");
    if (!rec || !rec.hash || Date.now() > Number(rec.exp || 0) || rec.hash !== incomingHash) {
      return Response.json({ error: "Lien ou code de réinitialisation invalide ou expiré." }, { status: 400, headers: cors });
    }
    const users = await loadUsers();
    if (!users[emailReq]) return Response.json({ error: "Compte introuvable." }, { status: 404, headers: cors });
    users[emailReq].passwordHash = hashPassword(newPass);
    users[emailReq].activeSessions = [];
    users[emailReq].sessionMeta = {};
    await saveUsers(users);
    await storeSet(`kib_pwd_reset_${emailReq}`, { used: true, exp: 0 }, 60);
    await appendAuditLog({ action: "password_reset_completed", actor: getClientIp(request), target: emailReq, severity: "info" });
    return Response.json({ ok: true }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "adult_pin_save" || action === "adult_pin_verify") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email] || {};
    const existingPin = String(uRec.adultParental?.pin || "").trim();

    if (action === "adult_pin_verify") {
      if (!existingPin) {
        return Response.json({ ok: true, hasAdultPin: false, adultPinEnabled: false }, { status: 200, headers: cors });
      }
      if (uRec.adultParental?.enabled === false) {
        return Response.json({ ok: true, hasAdultPin: true, adultPinEnabled: false }, { status: 200, headers: cors });
      }
      const pinIn = String(body?.pin || "").trim().replace(/\D/g, "").slice(0, 4);
      if (pinIn === existingPin) {
        return Response.json({ ok: true, hasAdultPin: true, adultPinEnabled: true }, { status: 200, headers: cors });
      }
      return Response.json({ error: "Code parental Adulte +18 incorrect." }, { status: 403, headers: cors });
    }

    const cleanPin = String(body?.pin || "").trim().replace(/\D/g, "").slice(0, 4);
    const currentPin = String(body?.currentPin || "").trim().replace(/\D/g, "").slice(0, 4);
    const removePin = Boolean(body?.removePin);
    const hasEnabledArg = typeof body?.enabled === "boolean";
    const wantEnabled = hasEnabledArg ? body.enabled : true;

    if (existingPin) {
      const needsVerify = removePin || Boolean(cleanPin) || (hasEnabledArg && !wantEnabled);
      if (needsVerify && currentPin !== existingPin) {
        return Response.json({ error: "Code parental actuel incorrect." }, { status: 403, headers: cors });
      }
    }

    if (removePin) {
      uRec.adultParental = null;
    } else {
      const nextPin = cleanPin || existingPin;
      if (nextPin.length !== 4) {
        return Response.json({ error: "Le code parental doit contenir exactement 4 chiffres." }, { status: 400, headers: cors });
      }
      uRec.adultParental = {
        pin: nextPin,
        enabled: wantEnabled,
        updatedAt: Date.now()
      };
    }

    users[email] = uRec;
    await saveUsers(users);
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    return Response.json(
      {
        ok: true,
        hasAdultPin: Boolean(uRec.adultParental?.pin),
        adultPinEnabled: uRec.adultParental ? uRec.adultParental.enabled !== false : true,
        user: buildPublicUser(email, uRec, tok, sharedAccess)
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "profile_save") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const name = String(body?.name || "").trim().slice(0, 30);
    const avatar = String(body?.avatar || "avatar_1").trim().slice(0, 50);
    const customAvatar = String(body?.customAvatar || "").trim().slice(0, 250000);
    const pin = String(body?.pin || "").trim().replace(/\D/g, "").slice(0, 4);
    const isKids = Boolean(body?.isKids);

    if (!name) return Response.json({ error: "Nom de profil requis." }, { status: 400, headers: cors });

    const users = await loadUsers();
    const uRec = users[email] || {};
    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    const tierInfo = getUserSubscriptionTier(uRec, sharedAccess);
    const canCustomAvatar = Boolean(
      tierInfo.effectiveNoAdsVipUntil > Date.now() ||
      tierInfo.effectiveAdultVipUntil > Date.now() ||
      (uRec.adFreeUntil && uRec.adFreeUntil > Date.now()) ||
      tierInfo.features.includes("multi_profile")
    );

    let profiles = (await storeGet(`kibangou_profiles_${email}`, [])) || [];
    if (!Array.isArray(profiles)) profiles = [];

    const isFirstProfile = profiles.length === 0;
    const id = body?.id || `prf_${Date.now()}`;
    const existingIdx = profiles.findIndex((p) => p.id === id);

    const maxAllowedProfiles = Math.max(1, Number(tierInfo.maxProfiles || (tierInfo.tier === "vip_noads" ? 5 : (tierInfo.tier === "pro" ? 3 : 1))));
    if (profiles.length >= 5 && existingIdx < 0) {
      return Response.json({ error: "Maximum 5 profils autorisés." }, { status: 400, headers: cors });
    }
    if (existingIdx < 0 && profiles.length >= 1 && !tierInfo.features.includes("multi_profile")) {
      return Response.json(
        {
          error: "Les profils supplémentaires et Enfants sont inclus dans les formules Pro (3 profils) et VIP (5 profils).",
          code: "UPGRADE_PRO_REQUIRED"
        },
        { status: 403, headers: cors }
      );
    }
    if (existingIdx < 0 && profiles.length >= maxAllowedProfiles) {
      return Response.json(
        {
          error: `Votre formule ${tierInfo.tierLabel} est limitée à ${maxAllowedProfiles} profils. Passez en VIP pour créer jusqu'à 5 profils.`,
          code: "UPGRADE_VIP_REQUIRED"
        },
        { status: 403, headers: cors }
      );
    }

    const isMain = existingIdx >= 0 ? Boolean(profiles[existingIdx].isMain) : isFirstProfile;
    const existingPin = existingIdx >= 0 ? profiles[existingIdx].pin : null;
    const finalIsKids = isMain ? false : isKids;
    const mainProfile = profiles.find((p) => p && p.isMain) || profiles[0];

    if (finalIsKids && !mainProfile?.pin) {
      return Response.json(
        {
          error: "Protégez d'abord votre profil Principal par un code PIN avant d'activer un profil Enfant.",
          code: "MAIN_PIN_REQUIRED"
        },
        { status: 400, headers: cors }
      );
    }

    const validAgeTiers = ["0-6", "7-10", "11-12"];
    const kidsAgeTier = finalIsKids && validAgeTiers.includes(String(body?.kidsAgeTier || ""))
      ? String(body.kidsAgeTier)
      : (finalIsKids ? "7-10" : "18+");
    const kidsDailyLimitRaw = Number(body?.kidsDailyLimitMin ?? (existingIdx >= 0 ? profiles[existingIdx].kidsDailyLimitMin : 0));
    const kidsDailyLimitMin = finalIsKids && [0, 30, 60, 90, 120, 180].includes(kidsDailyLimitRaw) ? kidsDailyLimitRaw : 0;
    const kidsBlockSearch = finalIsKids ? Boolean(body?.kidsBlockSearch ?? (existingIdx >= 0 ? profiles[existingIdx].kidsBlockSearch : false)) : false;
    const kidsBlockWatchParty = finalIsKids ? Boolean(body?.kidsBlockWatchParty ?? (existingIdx >= 0 ? profiles[existingIdx].kidsBlockWatchParty : true)) : false;
    const kidsBlockLiveNonKids = finalIsKids ? Boolean(body?.kidsBlockLiveNonKids ?? (existingIdx >= 0 ? profiles[existingIdx].kidsBlockLiveNonKids : true)) : false;

    const entry = {
      id,
      name,
      avatar: (canCustomAvatar && customAvatar) ? "custom" : avatar,
      customAvatar: canCustomAvatar ? (customAvatar || null) : null,
      pin: pin ? pin : (body?.pin === null || body?.removePin ? null : existingPin),
      isMain,
      isKids: finalIsKids,
      kidsAgeTier,
      kidsDailyLimitMin,
      kidsBlockSearch,
      kidsBlockWatchParty,
      kidsBlockLiveNonKids,
      createdAt: existingIdx >= 0 ? profiles[existingIdx].createdAt : Date.now(),
      updatedAt: Date.now()
    };

    if (existingIdx >= 0) {
      profiles[existingIdx] = entry;
    } else {
      profiles.push(entry);
    }

    await storeSet(`kibangou_profiles_${email}`, profiles);
    return Response.json({ ok: true, profile: entry, profiles }, { status: 200, headers: cors });
  }

  if (action === "profile_switch") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email];
    if (uRec && tok.sid) {
      uRec.sessionMeta = uRec.sessionMeta && typeof uRec.sessionMeta === "object" ? uRec.sessionMeta : {};
      uRec.sessionMeta[tok.sid] = {
        ...(uRec.sessionMeta[tok.sid] || { sid: tok.sid, label: summarizeUserAgent(request.headers.get("user-agent") || "") }),
        lastSeenAt: Date.now(),
        profileId: String(body?.profileId || "").slice(0, 50) || null,
        profileName: String(body?.profileName || "").slice(0, 40) || null,
        profileIsKids: Boolean(body?.isKids)
      };
      await saveUsers(users);
    }
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "profile_delete") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const targetId = String(body?.id || "");
    let profiles = (await storeGet(`kibangou_profiles_${email}`, [])) || [];
    if (!Array.isArray(profiles)) profiles = [];

    const target = profiles.find((p) => p.id === targetId);
    if (target?.isMain) {
      return Response.json({ error: "Le profil principal ne peut pas être supprimé." }, { status: 400, headers: cors });
    }

    profiles = profiles.filter((p) => p.id !== targetId);
    await storeSet(`kibangou_profiles_${email}`, profiles);
    return Response.json({ ok: true, profiles }, { status: 200, headers: cors });
  }

  if (action === "sync_save") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const prev = await getSyncByEmail(email);
    const nextResume = { ...(prev.resumeByProfile || {}) };
    if (body?.resumeByProfile && typeof body.resumeByProfile === "object") {
      for (const [pid, list] of Object.entries(body.resumeByProfile)) {
        if (Array.isArray(list)) nextResume[String(pid).slice(0, 40)] = list.slice(0, 30);
      }
    }
    const nextFavs = { ...(prev.favoritesByProfile || {}) };
    if (body?.favoritesByProfile && typeof body.favoritesByProfile === "object") {
      for (const [pid, list] of Object.entries(body.favoritesByProfile)) {
        if (Array.isArray(list)) nextFavs[String(pid).slice(0, 40)] = list.slice(0, 80);
      }
    }
    const nextPrefs = body?.prefs && typeof body.prefs === "object"
      ? { ...(prev.prefs || {}), ...body.prefs }
      : (prev.prefs || {});
    const nextIntros = body?.introMarkers && typeof body.introMarkers === "object"
      ? { ...(prev.introMarkers || {}), ...body.introMarkers }
      : (prev.introMarkers || {});
    const nextSync = {
      resumeByProfile: nextResume,
      favoritesByProfile: nextFavs,
      prefs: nextPrefs,
      introMarkers: nextIntros,
      updatedAt: Date.now()
    };
    await saveSyncByEmail(email, nextSync);
    return Response.json({ ok: true, sync: nextSync }, { status: 200, headers: cors });
  }

  if (action === "device_revoke") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const targetSid = String(body?.sid || "").trim();
    if (!targetSid) return Response.json({ error: "sid requis." }, { status: 400, headers: cors });
    const uRec = await getUserByEmail(email);
    if (!uRec) return Response.json({ error: "Compte introuvable." }, { status: 404, headers: cors });
    uRec.activeSessions = (Array.isArray(uRec.activeSessions) ? uRec.activeSessions : []).filter((s) => s !== targetSid);
    if (uRec.sessionMeta && uRec.sessionMeta[targetSid]) delete uRec.sessionMeta[targetSid];
    await saveUserByEmail(email, uRec);
    return Response.json({ ok: true, revokedSid: targetSid, activeSessions: uRec.activeSessions }, { status: 200, headers: cors });
  }

  if (action === "billing_save") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) {
      return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });
    }
    const email = String(tok.email).toLowerCase();
    const users = await loadUsers();
    const uRec = users[email];
    if (!uRec) {
      return Response.json({ error: "Compte introuvable." }, { status: 404, headers: cors });
    }
    const current = normalizeBillingPrefs(uRec.billingPrefs);
    const nextPrefs = {
      paymentAccount: current.paymentAccount,
      autoRenew: { ...current.autoRenew },
      notifications: { ...current.notifications }
    };

    if (body?.clearPaymentAccount === true) {
      nextPrefs.paymentAccount = null;
      nextPrefs.autoRenew.enabled = false;
      nextPrefs.autoRenew.updatedAt = Date.now();
    } else if (body?.paymentAccount && typeof body.paymentAccount === "object") {
      const sanitizedAcc = sanitizeBillingPaymentAccount({
        ...body.paymentAccount,
        updatedAt: Date.now()
      });
      const digitsOnly = String(sanitizedAcc?.phone || "").replace(/\D/g, "");
      if (!sanitizedAcc || !sanitizedAcc.network || digitsOnly.length < 6) {
        return Response.json(
          { error: "Veuillez saisir un opérateur et un numéro Mobile Money valide (min. 6 chiffres)." },
          { status: 400, headers: cors }
        );
      }
      if (!sanitizedAcc.fullName) {
        sanitizedAcc.fullName = uRec.name || email.split("@")[0];
      }
      nextPrefs.paymentAccount = sanitizedAcc;
    }

    if (body?.autoRenew && typeof body.autoRenew === "object") {
      const plansMap = await getDynamicPlansMap();
      const requestedPlanId = String(body.autoRenew.planId || nextPrefs.autoRenew.planId || "pro_1m").trim();
      if (body.autoRenew.planId && !plansMap?.[requestedPlanId]) {
        return Response.json({ error: "Formule de renouvellement invalide." }, { status: 400, headers: cors });
      }
      const resolvedPlan = resolvePlanById(plansMap, requestedPlanId);
      if (!resolvedPlan) {
        return Response.json({ error: "Formule de renouvellement invalide." }, { status: 400, headers: cors });
      }
      const nextEnabled = Boolean(body.autoRenew.enabled);
      if (nextEnabled && !nextPrefs.paymentAccount) {
        return Response.json(
          { error: "Enregistrez d'abord un compte Mobile Money avant d'activer le paiement automatique." },
          { status: 400, headers: cors }
        );
      }
      const remDays = Number(body.autoRenew.notifyBeforeDays);
      nextPrefs.autoRenew = {
        enabled: nextEnabled,
        planId: resolvedPlan.id,
        includeAdult: Boolean(body.autoRenew.includeAdult),
        notifyBeforeDays: [1, 3, 7].includes(remDays) ? remDays : nextPrefs.autoRenew.notifyBeforeDays,
        updatedAt: Date.now()
      };
    }

    if (body?.notifications && typeof body.notifications === "object") {
      nextPrefs.notifications = {
        renewalReminder: body.notifications.renewalReminder !== undefined ? Boolean(body.notifications.renewalReminder) : current.notifications.renewalReminder,
        receiptEmail: body.notifications.receiptEmail !== undefined ? Boolean(body.notifications.receiptEmail) : current.notifications.receiptEmail,
        promoAlerts: body.notifications.promoAlerts !== undefined ? Boolean(body.notifications.promoAlerts) : current.notifications.promoAlerts
      };
    }

    uRec.billingPrefs = nextPrefs;
    users[email] = uRec;
    await saveUsers(users);

    const sharedAccess = await getActiveSharedAccessForMember(email, users);
    return Response.json(
      {
        ok: true,
        billingPrefs: nextPrefs,
        user: buildPublicUser(email, uRec, tok, sharedAccess)
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "profile_verify_pin") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: cors });

    const email = String(tok.email).toLowerCase();
    const targetId = String(body?.id || "");
    const mode = String(body?.mode || "");
    const pin = String(body?.pin || "").trim().replace(/\D/g, "");
    const profiles = (await storeGet(`kibangou_profiles_${email}`, [])) || [];

    if (mode === "parent" || targetId === "__parent__") {
      const parentProf = profiles.find((pr) => pr.isMain) || profiles.find((pr) => !pr.isKids && pr.pin) || profiles[0];
      if (!parentProf) return Response.json({ ok: true, noParentPin: true }, { status: 200, headers: cors });
      if (parentProf.pin) {
        if (parentProf.pin === pin) return Response.json({ ok: true }, { status: 200, headers: cors });
        return Response.json({ error: "Code PIN parental incorrect." }, { status: 403, headers: cors });
      }
      if (body?.setPin && pin.length === 4) {
        parentProf.pin = pin;
        await storeSet(`kibangou_profiles_${email}`, profiles);
        return Response.json({ ok: true, pinSet: true }, { status: 200, headers: cors });
      }
      return Response.json({ ok: true, hasPin: false }, { status: 200, headers: cors });
    }

    const p = profiles.find((pr) => pr.id === targetId);
    if (!p) return Response.json({ error: "Profil introuvable." }, { status: 404, headers: cors });
    if (!p.pin || p.pin === pin) {
      return Response.json({ ok: true }, { status: 200, headers: cors });
    }
    return Response.json({ error: "Code PIN incorrect." }, { status: 403, headers: cors });
  }

  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  const name = String(body?.name || "").trim().slice(0, 48);
  const ref = String(body?.ref || "").trim().toUpperCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "Adresse e-mail invalide." }, { status: 400, headers: cors });
  }
  if (password.length < 6) {
    return Response.json({ error: "Le mot de passe doit contenir au moins 6 caractères." }, { status: 400, headers: cors });
  }

  const users = await loadUsers();
  let newReferredBy = null;

  if (action === "register" || action === "login") {
    const rlAuth = await checkRateLimitAsync(request, `auth_${action}`, action === "register" ? 10 : 20, 60_000);
    if (!rlAuth.ok) {
      return Response.json(
        { error: "Trop de tentatives rapprochées. Veuillez patienter une minute." },
        { status: 429, headers: { ...cors, "Retry-After": String(rlAuth.retryAfterSec) } }
      );
    }
    const risk = await evaluateBehavioralRisk(request, {
      surface: `auth_${action}`,
      actorId: email,
      isMutation: true,
      extraSignals: { accountCreation: action === "register" }
    });
    if (risk.level >= 4) {
      return Response.json(
        { error: "Activité automatisée suspecte détectée. Accès temporairement restreint." },
        { status: 429, headers: { ...cors, "Retry-After": String(risk.retryAfterSec || 60) } }
      );
    }
    if (process.env.TURNSTILE_SECRET || risk.turnstileRequired) {
      const tsToken = body?.["cf-turnstile-response"] || body?.turnstileToken || request.headers.get("cf-turnstile-response") || "";
      if (process.env.TURNSTILE_SECRET) {
        const tsCheck = await verifyTurnstileServerSide({
          token: tsToken,
          expectedAction: action === "register" ? "signup" : "login",
          clientIp: getClientIp(request)
        });
        if (!tsCheck.ok) {
          return Response.json({ error: tsCheck.error, turnstileRequired: true }, { status: 403, headers: cors });
        }
      }
    }
  }

  if (action === "register") {
    if (users[email]) {
      return Response.json({ error: "Un compte existe déjà avec cet e-mail." }, { status: 409, headers: cors });
    }
    const referredBy = applyReferralReward(users, email, ref);
    newReferredBy = referredBy;
    users[email] = {
      email,
      name: name || email.split("@")[0],
      provider: "email",
      referralCode: makeReferralCode(email),
      referredBy,
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
      lastSeen: Date.now()
    };
    await applySignupPromoIfEligible(users[email]);
    await saveUsers(users);

    await storeSet(`kibangou_profiles_${email}`, [{
      id: "prf_main",
      name: name || email.split("@")[0],
      avatar: "avatar_1",
      isMain: true,
      isKids: false,
      createdAt: Date.now()
    }]);
  } else if (action === "login") {
    const existing = users[email];
    if (!existing) {
      return Response.json(
        { error: "Aucun compte trouvé avec cet e-mail. Cliquez sur « Créer un compte » pour vous inscrire.", code: "ACCOUNT_NOT_FOUND" },
        { status: 404, headers: cors }
      );
    }
    if (existing.banned) {
      return Response.json({ error: "Ce compte a été suspendu par l'administrateur." }, { status: 403, headers: cors });
    }
    const lockRec = await storeGet(`login_fail_${email}`, { count: 0, until: 0 });
    if (lockRec && Number(lockRec.until || 0) > Date.now()) {
      return Response.json(
        { error: "Compte temporairement verrouillé suite à plusieurs tentatives. Réessayez dans 15 minutes." },
        { status: 429, headers: cors }
      );
    }
    if (!verifyPassword(password, existing.passwordHash)) {
      const nextCount = Number(lockRec?.count || 0) + 1;
      const lockedUntil = nextCount >= LOGIN_FAIL_MAX ? Date.now() + LOGIN_LOCKOUT_MS : 0;
      await storeSet(`login_fail_${email}`, { count: nextCount, until: lockedUntil }, 900);
      if (lockedUntil) {
        await appendAuditLog({ action: "login_brute_force_lockout", actor: getClientIp(request), target: email, severity: "warn" });
      }
      return Response.json({ error: "Mot de passe incorrect." }, { status: 401, headers: cors });
    }
    if (lockRec?.count > 0) {
      await storeSet(`login_fail_${email}`, { count: 0, until: 0 }, 60);
    }
    if (existing.passwordHash && !String(existing.passwordHash).startsWith("scrypt$")) {
      existing.passwordHash = hashPassword(password);
    }
    existing.referralCode = existing.referralCode || makeReferralCode(email);
    existing.lastSeen = Date.now();
    await saveUsers(users);

    const existingProfiles = await storeGet(`kibangou_profiles_${email}`, null);
    if (!Array.isArray(existingProfiles) || existingProfiles.length === 0) {
      await storeSet(`kibangou_profiles_${email}`, [{
        id: "prf_main",
        name: (users[email] && users[email].name) || email.split("@")[0],
        avatar: "avatar_1",
        isMain: true,
        isKids: false,
        createdAt: Date.now()
      }]);
    }
  } else {
    return Response.json({ error: "Action invalide." }, { status: 400, headers: cors });
  }

  if (newReferredBy) {
    await recordReferralSignup({
      sponsorEmail: newReferredBy,
      newEmail: email,
      newName: users[email]?.name || name || email.split("@")[0]
    });
  }

  const sid = crypto.randomBytes(8).toString("hex");
  const uRec = users[email] || {};
  const sharedAccess = await getActiveSharedAccessForMember(email, users);
  registerUserSession(uRec, sid, sharedAccess, request.headers.get("user-agent") || "");
  users[email] = uRec;
  await saveUsers(users);

  const userObj = buildPublicUser(email, uRec, { provider: "email" }, sharedAccess);

  const sessionToken = signToken({
    ...userObj,
    sid,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
  });

  return Response.json(
    { ok: true, user: userObj, token: sessionToken },
    {
      status: 200,
      headers: {
        ...cors,
        "Set-Cookie": buildSessionCookie(sessionToken, isHttps),
        "Cache-Control": "no-store"
      }
    }
  );
}
