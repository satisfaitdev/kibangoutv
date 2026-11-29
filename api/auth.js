import crypto from "node:crypto";
import { storeGet, storeSet } from "./_store.js";
import { checkRateLimit, signHmacToken, verifyHmacToken } from "./_security.js";

const COOKIE_NAME = "kibangou_session";
const SESSION_TTL_SEC = 60 * 60 * 24 * 30; // 30 jours

function getMaxScreens(uRec) {
  const now = Date.now();
  if ((uRec?.noAdsVipUntil && uRec.noAdsVipUntil > now) || (uRec?.adultVipUntil && uRec.adultVipUntil > now)) {
    return 4;
  }
  if (uRec?.adFreeUntil && uRec.adFreeUntil > now) {
    return 2;
  }
  return 1;
}

function signToken(payloadObj) {
  return signHmacToken(payloadObj);
}

function verifyToken(token) {
  return verifyHmacToken(token);
}

function registerUserSession(uRec, sid) {
  const max = getMaxScreens(uRec);
  const list = Array.isArray(uRec.activeSessions) ? uRec.activeSessions.filter(Boolean) : [];
  const next = list.filter((id) => id !== sid);
  next.push(sid);
  uRec.activeSessions = next.slice(-max);
  return uRec.activeSessions;
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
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
  return (await storeGet("kibangou_users", {})) || {};
}

async function saveUsers(users) {
  await storeSet("kibangou_users", users);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, keyHex] = String(storedHash || "").split(":");
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, "hex");
  return derived.length === keyBuf.length && crypto.timingSafeEqual(derived, keyBuf);
}

function makeReferralCode(email) {
  return "KIB-" + crypto.createHash("sha256").update(String(email || "").toLowerCase()).digest("hex").slice(0, 6).toUpperCase();
}

function applyReferralReward(users, newEmail, refCode) {
  const cleanRef = String(refCode || "").trim().toUpperCase();
  if (!cleanRef) return null;
  const sponsor = Object.values(users).find((u) => (u.referralCode || makeReferralCode(u.email)) === cleanRef);
  if (!sponsor || sponsor.email === newEmail) return null;
  sponsor.referralCode = sponsor.referralCode || makeReferralCode(sponsor.email);
  sponsor.referralCount = (sponsor.referralCount || 0) + 1;
  sponsor.adFreeUntil = Math.max(Date.now(), sponsor.adFreeUntil || 0) + 86400000;
  return sponsor.email;
}

function getOrigin(request) {
  const url = new URL(request.url, "https://kibangoutv.vercel.app");
  const fwdProto = request.headers.get("x-forwarded-proto");
  const fwdHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (fwdHost) {
    return `${fwdProto || "https"}://${fwdHost}`;
  }
  return url.origin;
}

export async function GET(request) {
  const url = new URL(request.url, "https://kibangoutv.vercel.app");
  const action = url.searchParams.get("action") || (url.pathname.includes("google/callback") ? "google_callback" : "me");
  const origin = getOrigin(request);
  const isHttps = origin.startsWith("https://");
  const googleClientId = process.env.GOOGLE_CLIENT_ID || "";
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
  const redirectUri = `${origin}/api/auth/google/callback`;

  if (action === "config") {
    return Response.json({
      googleEnabled: Boolean(googleClientId && googleClientSecret),
      redirectUri
    });
  }

  if (action === "profiles") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    let profiles = await storeGet(`kibangou_profiles_${tok.email}`, []);
    if (!Array.isArray(profiles) || profiles.length === 0) {
      const initialProfile = {
        id: "prf_main",
        name: tok.name || tok.email.split("@")[0],
        avatar: "avatar_1",
        isMain: true,
        createdAt: Date.now()
      };
      profiles = [initialProfile];
      await storeSet(`kibangou_profiles_${tok.email}`, profiles);
    }
    return Response.json({ profiles }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }

  if (action === "me") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const session = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!session) {
      return Response.json({ authenticated: false }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    const users = await loadUsers();
    const uRec = users[String(session.email || "").toLowerCase()] || {};
    if (uRec.banned) {
      return Response.json({ authenticated: false, banned: true }, { status: 200, headers: { "Cache-Control": "no-store" } });
    }
    if (session.sid && Array.isArray(uRec.activeSessions) && !uRec.activeSessions.includes(session.sid)) {
      return Response.json(
        { authenticated: false, evicted: true },
        { status: 200, headers: { "Set-Cookie": buildClearCookie(isHttps), "Cache-Control": "no-store" } }
      );
    }
    const maxScreens = getMaxScreens(uRec);
    return Response.json(
      {
        authenticated: true,
        activeDevices: Array.isArray(uRec.activeSessions) ? uRec.activeSessions.length : 1,
        maxDevices: maxScreens,
        user: {
          email: session.email,
          name: session.name || session.email.split("@")[0],
          picture: session.picture || "",
          provider: session.provider || "email",
          referralCode: uRec.referralCode || makeReferralCode(session.email),
          referralCount: uRec.referralCount || 0,
          adFreeUntil: uRec.adFreeUntil || 0,
          adultVipUntil: uRec.adultVipUntil || 0,
          noAdsVipUntil: uRec.noAdsVipUntil || 0
        }
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (action === "tv_pair_init") {
    const rl = checkRateLimit(request, "tv_pair_init", 20, 60_000);
    if (!rl.ok) {
      return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } });
    }
    const code = crypto.randomBytes(3).toString("hex").toUpperCase();
    const pairKey = `tv_pair_${code}`;
    await storeSet(pairKey, { status: "pending", createdAt: Date.now() }, 600);
    return Response.json(
      { code, pairUrl: `${origin}/?tv_pair=${code}` },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (action === "tv_pair_status") {
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
    if (!code) return Response.json({ status: "invalid" }, { status: 400 });
    const rec = await storeGet(`tv_pair_${code}`, null);
    if (!rec) return Response.json({ status: "expired" }, { status: 200, headers: { "Cache-Control": "no-store" } });
    if (rec.status === "linked" && rec.user) {
      const sessionToken = signToken({ ...rec.user, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC });
      return Response.json(
        { status: "linked", user: rec.user },
        {
          status: 200,
          headers: {
            "Set-Cookie": buildSessionCookie(sessionToken, isHttps),
            "Cache-Control": "no-store"
          }
        }
      );
    }
    return Response.json({ status: rec.status || "pending" }, { status: 200, headers: { "Cache-Control": "no-store" } });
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
        provider: "google",
        referralCode: users[gEmail]?.referralCode || makeReferralCode(gEmail),
        referredBy,
        createdAt: users[gEmail]?.createdAt || Date.now(),
        lastSeen: Date.now()
      };
      registerUserSession(users[gEmail], sid);
      await saveUsers(users);

      const existingProfiles = await storeGet(`kibangou_profiles_${gEmail}`, null);
      if (!Array.isArray(existingProfiles) || existingProfiles.length === 0) {
        await storeSet(`kibangou_profiles_${gEmail}`, [{
          id: "prf_main",
          name: profile.name || gEmail.split("@")[0],
          avatar: "avatar_1",
          isMain: true,
          createdAt: Date.now()
        }]);
      }

      const sessionToken = signToken({
        email: profile.email,
        name: profile.name || profile.email.split("@")[0],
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

  return Response.json({ error: "Unknown auth action" }, { status: 400 });
}

export async function POST(request) {
  const url = new URL(request.url, "https://kibangoutv.vercel.app");
  const action = url.searchParams.get("action") || "login";
  const origin = getOrigin(request);
  const isHttps = origin.startsWith("https://");

  if (action === "logout") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const session = verifyToken(cookies[COOKIE_NAME]);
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
      { status: 200, headers: { "Set-Cookie": buildClearCookie(isHttps) } }
    );
  }

  if (action === "tv_pair_confirm") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const session = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!session || !session.email) {
      return Response.json({ error: "Connectez-vous d'abord sur votre téléphone pour lier la TV." }, { status: 401 });
    }
    const bodyPair = await request.json().catch(() => null);
    const code = String(bodyPair?.code || "").trim().toUpperCase();
    const rec = code ? await storeGet(`tv_pair_${code}`, null) : null;
    if (!rec) {
      return Response.json({ error: "Code TV invalide ou expiré." }, { status: 404 });
    }
    const users = await loadUsers();
    const uRec = users[String(session.email).toLowerCase()] || {};
    const linkedUser = {
      email: session.email,
      name: session.name || session.email.split("@")[0],
      picture: session.picture || "",
      provider: session.provider || "email",
      referralCode: uRec.referralCode || makeReferralCode(session.email),
      referralCount: uRec.referralCount || 0,
      adFreeUntil: uRec.adFreeUntil || 0,
      adultVipUntil: uRec.adultVipUntil || 0,
      noAdsVipUntil: uRec.noAdsVipUntil || 0
    };
    await storeSet(`tv_pair_${code}`, { status: "linked", user: linkedUser, ts: Date.now() }, 600);
    return Response.json({ ok: true }, { status: 200 });
  }

  const rlAuth = checkRateLimit(request, `auth_${action}`, 15, 60_000);
  if (!rlAuth.ok) {
    return Response.json(
      { error: "Trop de tentatives. Réessayez dans une minute." },
      { status: 429, headers: { "Retry-After": String(rlAuth.retryAfterSec) } }
    );
  }

  const body = await request.json().catch(() => null);

  if (action === "profile_save") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401 });

    const name = String(body?.name || "").trim().slice(0, 30);
    const avatar = String(body?.avatar || "avatar_1").trim().slice(0, 50);
    const customAvatar = String(body?.customAvatar || "").trim().slice(0, 100000);
    const pin = String(body?.pin || "").trim().replace(/\D/g, "").slice(0, 4);
    const isKids = Boolean(body?.isKids);

    if (!name) return Response.json({ error: "Nom de profil requis." }, { status: 400 });

    const users = await loadUsers();
    const uRec = users[String(tok.email).toLowerCase()] || {};
    const isVip = Boolean(
      (uRec.noAdsVipUntil && uRec.noAdsVipUntil > Date.now()) ||
      (uRec.adultVipUntil && uRec.adultVipUntil > Date.now()) ||
      (uRec.adFreeUntil && uRec.adFreeUntil > Date.now())
    );

    let profiles = (await storeGet(`kibangou_profiles_${tok.email}`, [])) || [];
    if (!Array.isArray(profiles)) profiles = [];

    const isFirstProfile = profiles.length === 0;
    const id = body?.id || `prf_${Date.now()}`;
    const existingIdx = profiles.findIndex((p) => p.id === id);

    if (profiles.length >= 5 && existingIdx < 0) {
      return Response.json({ error: "Maximum 5 profils autorisés." }, { status: 400 });
    }

    const isMain = existingIdx >= 0 ? Boolean(profiles[existingIdx].isMain) : isFirstProfile;
    const existingPin = existingIdx >= 0 ? profiles[existingIdx].pin : null;

    const entry = {
      id,
      name,
      avatar: (isVip && customAvatar) ? "custom" : avatar,
      customAvatar: isVip ? customAvatar : null,
      pin: pin ? pin : (body?.pin === null || body?.removePin ? null : existingPin),
      isMain,
      isKids,
      createdAt: existingIdx >= 0 ? profiles[existingIdx].createdAt : Date.now(),
      updatedAt: Date.now()
    };

    if (existingIdx >= 0) {
      profiles[existingIdx] = entry;
    } else {
      profiles.push(entry);
    }

    await storeSet(`kibangou_profiles_${tok.email}`, profiles);
    return Response.json({ ok: true, profile: entry, profiles }, { status: 200 });
  }

  if (action === "profile_delete") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401 });

    const targetId = String(body?.id || "");
    let profiles = (await storeGet(`kibangou_profiles_${tok.email}`, [])) || [];
    if (!Array.isArray(profiles)) profiles = [];

    const target = profiles.find((p) => p.id === targetId);
    if (target?.isMain) {
      return Response.json({ error: "Le profil principal ne peut pas être supprimé." }, { status: 400 });
    }

    profiles = profiles.filter((p) => p.id !== targetId);
    await storeSet(`kibangou_profiles_${tok.email}`, profiles);
    return Response.json({ ok: true, profiles }, { status: 200 });
  }

  if (action === "profile_verify_pin") {
    const cookies = parseCookies(request.headers.get("cookie") || "");
    const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const tok = verifyToken(cookies[COOKIE_NAME] || bearer);
    if (!tok || !tok.email) return Response.json({ error: "Non authentifié." }, { status: 401 });

    const targetId = String(body?.id || "");
    const pin = String(body?.pin || "").trim().replace(/\D/g, "");
    const profiles = (await storeGet(`kibangou_profiles_${tok.email}`, [])) || [];
    const p = profiles.find((pr) => pr.id === targetId);
    if (!p) return Response.json({ error: "Profil introuvable." }, { status: 404 });
    if (!p.pin || p.pin === pin) {
      return Response.json({ ok: true }, { status: 200 });
    }
    return Response.json({ error: "Code PIN incorrect." }, { status: 403 });
  }

  const email = String(body?.email || "").trim().toLowerCase();
  const password = String(body?.password || "");
  const name = String(body?.name || "").trim();
  const ref = String(body?.ref || "").trim().toUpperCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "Adresse e-mail invalide." }, { status: 400 });
  }
  if (password.length < 6) {
    return Response.json({ error: "Le mot de passe doit contenir au moins 6 caractères." }, { status: 400 });
  }

  const users = await loadUsers();

  if (action === "register") {
    if (users[email]) {
      return Response.json({ error: "Un compte existe déjà avec cet e-mail." }, { status: 409 });
    }
    const referredBy = applyReferralReward(users, email, ref);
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
    await saveUsers(users);

    // Auto-création du premier profil principal
    await storeSet(`kibangou_profiles_${email}`, [{
      id: "prf_main",
      name: name || email.split("@")[0],
      avatar: "avatar_1",
      isMain: true,
      createdAt: Date.now()
    }]);
  } else if (action === "login") {
    const existing = users[email];
    if (existing) {
      if (existing.banned) {
        return Response.json({ error: "Ce compte a été suspendu par l'administrateur." }, { status: 403 });
      }
      if (!verifyPassword(password, existing.passwordHash)) {
        return Response.json({ error: "Mot de passe incorrect." }, { status: 401 });
      }
      existing.referralCode = existing.referralCode || makeReferralCode(email);
      existing.lastSeen = Date.now();
      await saveUsers(users);
    } else {
      const referredBy = applyReferralReward(users, email, ref);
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
      await saveUsers(users);
    }

    // Si l'utilisateur n'a pas encore de profil, en créer un automatiquement
    const existingProfiles = await storeGet(`kibangou_profiles_${email}`, null);
    if (!Array.isArray(existingProfiles) || existingProfiles.length === 0) {
      await storeSet(`kibangou_profiles_${email}`, [{
        id: "prf_main",
        name: (users[email] && users[email].name) || email.split("@")[0],
        avatar: "avatar_1",
        isMain: true,
        createdAt: Date.now()
      }]);
    }
  } else {
    return Response.json({ error: "Action invalide." }, { status: 400 });
  }

  const sid = crypto.randomBytes(8).toString("hex");
  const uRec = users[email] || {};
  registerUserSession(uRec, sid);
  users[email] = uRec;
  await saveUsers(users);

  const userObj = {
    email,
    name: uRec.name || email.split("@")[0],
    picture: "",
    provider: "email",
    referralCode: uRec.referralCode || makeReferralCode(email),
    referralCount: uRec.referralCount || 0,
    adFreeUntil: uRec.adFreeUntil || 0,
    adultVipUntil: uRec.adultVipUntil || 0,
    noAdsVipUntil: uRec.noAdsVipUntil || 0
  };

  const sessionToken = signToken({
    ...userObj,
    sid,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
  });

  return Response.json(
    { ok: true, user: userObj },
    {
      status: 200,
      headers: {
        "Set-Cookie": buildSessionCookie(sessionToken, isHttps),
        "Cache-Control": "no-store"
      }
    }
  );
}
