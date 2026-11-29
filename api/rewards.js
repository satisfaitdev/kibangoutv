import crypto from "node:crypto";
import { storeGet, storeSet } from "./_store.js";
import { checkRateLimit, verifyHmacToken, buildCorsHeaders } from "./_security.js";

// ─── Clés Redis ───────────────────────────────────────────────────────────────
const KEY_WALLETS   = "kibangou_wallets";
const KEY_TXNS      = "kibangou_wallet_txns";
const KEY_SESSIONS  = "kibangou_ad_sessions";
const KEY_USERS     = "kibangou_users";
const KEY_MON_CFG   = "kibangou_monetization_cfg";

const COOKIE_SESSION = "kibangou_session";
const MAX_TXNS = 500;
const AD_SESSION_TTL = 300; // 5 min
const AD_SESSION_GRACE = 120; // 2 min de grâce après TTL

// ─── Config par défaut ────────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  // Récompenses pub
  coinsPerRewardedAd: 10,
  maxRewardedAdsPerDay: 10,
  // Conversion coins → temps
  conversionRates: [
    { coins: 20,  minutes: 15  },
    { coins: 50,  minutes: 45  },
    { coins: 100, minutes: 120 },
    { coins: 250, minutes: 360 },
    { coins: 500, minutes: 1440 }
  ],
  // Limites anti-abus
  minAdDurationSec: 10,
  rewardedAdCooldownSec: 30,
  updatedAt: 0
};

// ─── Helpers ──────────────────────────────────────────────────────────────────
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function getSession(request) {
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const bearer  = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return verifyHmacToken(cookies[COOKIE_SESSION] || bearer);
}

async function getWallet(email) {
  const wallets = await storeGet(KEY_WALLETS, {});
  return wallets[email] || { coins: 0, earned: 0, spent: 0, viewingMinutes: 0, dailyAdsWatched: 0, dailyAdsDate: "" };
}

async function saveWallet(email, wallet) {
  const wallets = await storeGet(KEY_WALLETS, {});
  wallets[email] = wallet;
  await storeSet(KEY_WALLETS, wallets);
}

async function appendTxn(txn) {
  const list = (await storeGet(KEY_TXNS, [])) || [];
  list.unshift(txn);
  await storeSet(KEY_TXNS, list.slice(0, MAX_TXNS));
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

function corsHeaders(req) {
  return buildCorsHeaders(req, "GET, POST, OPTIONS");
}

// ─── OPTIONS ──────────────────────────────────────────────────────────────────
export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

// ─── GET ──────────────────────────────────────────────────────────────────────
export async function GET(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "wallet";
  const cors   = corsHeaders(request);

  // ── Config publique (coins par pub, conversion, etc.) ──
  if (action === "config") {
    const cfg = await storeGet(KEY_MON_CFG, DEFAULT_CONFIG);
    return Response.json({ ...DEFAULT_CONFIG, ...cfg }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  // ── Wallet utilisateur ──
  const session = getSession(request);
  if (!session?.email) {
    return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });
  }
  const email = String(session.email).toLowerCase();

  if (action === "wallet") {
    const wallet = await getWallet(email);
    const txns   = ((await storeGet(KEY_TXNS, [])) || []).filter(t => t.email === email).slice(0, 50);
    const cfg    = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    return Response.json(
      { wallet, transactions: txns, conversionRates: cfg.conversionRates },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "history") {
    const all  = (await storeGet(KEY_TXNS, [])) || [];
    const mine = all.filter(t => t.email === email).slice(0, 100);
    return Response.json({ transactions: mine }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}

// ─── POST ─────────────────────────────────────────────────────────────────────
export async function POST(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "";
  const cors   = corsHeaders(request);

  // ── Démarrer une session pub récompensée ──────────────────────────────────
  if (action === "ad_session_start") {
    const rl = checkRateLimit(request, "ad_start", 20, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email  = String(session.email).toLowerCase();
    const cfg    = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const wallet = await getWallet(email);
    const today  = todayUTC();

    // Anti-abus : limite daily
    const dailyCount = wallet.dailyAdsDate === today ? (wallet.dailyAdsWatched || 0) : 0;
    if (dailyCount >= cfg.maxRewardedAdsPerDay) {
      return Response.json(
        { error: `Limite atteinte : ${cfg.maxRewardedAdsPerDay} pubs récompensées par jour.`, limitReached: true },
        { status: 429, headers: cors }
      );
    }

    const body      = await request.json().catch(() => ({}));
    const adType    = String(body.adType || "rewarded").slice(0, 32);
    const sessionId = `ads_${crypto.randomBytes(12).toString("hex")}`;
    const nonce     = crypto.randomBytes(8).toString("hex");

    // Enregistrer la session avec TTL
    const sessions = await storeGet(KEY_SESSIONS, {});
    sessions[sessionId] = {
      email,
      adType,
      nonce,
      startedAt: Date.now(),
      expiresAt: Date.now() + (AD_SESSION_TTL + AD_SESSION_GRACE) * 1000,
      verified:  false
    };
    await storeSet(KEY_SESSIONS, sessions);

    return Response.json(
      {
        sessionId,
        nonce,
        coinsReward: cfg.coinsPerRewardedAd,
        expiresIn:   AD_SESSION_TTL,
        dailyRemaining: cfg.maxRewardedAdsPerDay - dailyCount
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // ── Vérifier et créditer une session pub récompensée ─────────────────────
  if (action === "ad_session_verify") {
    const rl = checkRateLimit(request, "ad_verify", 15, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body  = await request.json().catch(() => ({}));
    const { sessionId, nonce, durationSec } = body;

    if (!sessionId || !nonce) {
      return Response.json({ error: "sessionId et nonce requis." }, { status: 400, headers: cors });
    }

    const sessions = await storeGet(KEY_SESSIONS, {});
    const adSess   = sessions[sessionId];

    // Vérifications sécurité
    if (!adSess) return Response.json({ error: "Session publicitaire introuvable ou expirée." }, { status: 404, headers: cors });
    if (adSess.email !== email) return Response.json({ error: "Session invalide." }, { status: 403, headers: cors });
    if (adSess.nonce !== nonce) return Response.json({ error: "Nonce invalide." }, { status: 403, headers: cors });
    if (adSess.verified) return Response.json({ error: "Récompense déjà créditée pour cette session.", alreadyCredited: true }, { status: 409, headers: cors });
    if (Date.now() > adSess.expiresAt) return Response.json({ error: "Session expirée." }, { status: 410, headers: cors });

    const cfg = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const dur = Number(durationSec) || 0;
    if (dur < cfg.minAdDurationSec) {
      return Response.json(
        { error: `Durée insuffisante. Minimum ${cfg.minAdDurationSec}s requis.` },
        { status: 400, headers: cors }
      );
    }

    // Marquer comme vérifié (idempotence)
    sessions[sessionId].verified  = true;
    sessions[sessionId].verifiedAt = Date.now();
    await storeSet(KEY_SESSIONS, sessions);

    // Créditer les coins
    const wallet    = await getWallet(email);
    const today     = todayUTC();
    const prevCount = wallet.dailyAdsDate === today ? (wallet.dailyAdsWatched || 0) : 0;

    if (prevCount >= cfg.maxRewardedAdsPerDay) {
      return Response.json({ error: "Limite quotidienne atteinte.", limitReached: true }, { status: 429, headers: cors });
    }

    const reward = cfg.coinsPerRewardedAd;
    wallet.coins           = (wallet.coins || 0) + reward;
    wallet.earned          = (wallet.earned || 0) + reward;
    wallet.dailyAdsDate    = today;
    wallet.dailyAdsWatched = prevCount + 1;
    await saveWallet(email, wallet);

    // Journal transaction
    await appendTxn({
      id:    `rwd_${sessionId}`,
      email,
      type:  "rewarded_ad",
      coins: +reward,
      note:  `Pub récompensée (${adSess.adType || "rewarded"})`,
      ts:    Date.now()
    });

    return Response.json(
      {
        ok: true,
        coinsEarned: reward,
        newBalance:  wallet.coins,
        dailyAdsWatched: wallet.dailyAdsWatched,
        dailyRemaining:  Math.max(0, cfg.maxRewardedAdsPerDay - wallet.dailyAdsWatched)
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // ── Convertir coins → temps de visionnage ────────────────────────────────
  if (action === "redeem") {
    const rl = checkRateLimit(request, "redeem", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body  = await request.json().catch(() => ({}));
    const coins = Number(body.coins) || 0;

    if (coins <= 0) return Response.json({ error: "Montant de coins invalide." }, { status: 400, headers: cors });

    const cfg    = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const rate   = (cfg.conversionRates || DEFAULT_CONFIG.conversionRates)
      .find(r => r.coins === coins);

    if (!rate) {
      return Response.json(
        { error: "Montant invalide. Choisissez un montant de la liste.", validRates: cfg.conversionRates },
        { status: 400, headers: cors }
      );
    }

    const wallet = await getWallet(email);
    if ((wallet.coins || 0) < coins) {
      return Response.json(
        { error: `Solde insuffisant. Vous avez ${wallet.coins} coins, ${coins} requis.`, balance: wallet.coins },
        { status: 400, headers: cors }
      );
    }

    // Déduire coins et ajouter temps
    wallet.coins          = wallet.coins - coins;
    wallet.spent          = (wallet.spent || 0) + coins;
    wallet.viewingMinutes = (wallet.viewingMinutes || 0) + rate.minutes;
    await saveWallet(email, wallet);

    // Appliquer `adFreeUntil` sur le compte utilisateur
    const users = await storeGet(KEY_USERS, {});
    if (users[email]) {
      users[email].adFreeUntil = Math.max(Date.now(), users[email].adFreeUntil || 0) + rate.minutes * 60000;
      await storeSet(KEY_USERS, users);
    }

    const txnId = `rdm_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    await appendTxn({
      id:    txnId,
      email,
      type:  "redeem",
      coins: -coins,
      note:  `Conversion ${coins} coins → ${rate.minutes} min`,
      ts:    Date.now()
    });

    return Response.json(
      {
        ok: true,
        coinsSpent:      coins,
        minutesAdded:    rate.minutes,
        newBalance:      wallet.coins,
        newViewingMinutes: wallet.viewingMinutes
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // ── Créditer coins manuellement (depuis missions, daily, etc.) ───────────
  // Appelé en interne par missions.js et daily.js — nécessite X-Internal-Key
  if (action === "credit_coins") {
    const internalKey = request.headers.get("x-internal-key") || "";
    const expectedKey = process.env.ADMIN_KEY || "";
    if (!expectedKey || internalKey !== expectedKey) {
      return Response.json({ error: "Non autorisé." }, { status: 403, headers: cors });
    }

    const body   = await request.json().catch(() => ({}));
    const email  = String(body.email || "").toLowerCase();
    const amount = Number(body.amount) || 0;
    const note   = String(body.note || "Récompense").slice(0, 120);
    const type   = String(body.type || "reward").slice(0, 32);
    const ref    = String(body.ref || "").slice(0, 64);

    if (!email || amount <= 0) {
      return Response.json({ error: "email et amount requis." }, { status: 400, headers: cors });
    }

    // Idempotence via ref
    if (ref) {
      const existing = ((await storeGet(KEY_TXNS, [])) || []).find(t => t.ref === ref);
      if (existing) return Response.json({ ok: true, alreadyCredited: true, balance: (await getWallet(email)).coins }, { headers: cors });
    }

    const wallet = await getWallet(email);
    wallet.coins  = (wallet.coins || 0) + amount;
    wallet.earned = (wallet.earned || 0) + amount;
    await saveWallet(email, wallet);

    await appendTxn({ id: `cr_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`, email, type, coins: +amount, note, ref, ts: Date.now() });

    return Response.json({ ok: true, coinsAdded: amount, newBalance: wallet.coins }, { headers: cors });
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}
