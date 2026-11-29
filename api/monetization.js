import { storeGet, storeSet } from "./_store.js";
import { verifyHmacToken, buildCorsHeaders } from "./_security.js";

const KEY_MON_CFG  = "kibangou_monetization_cfg";
const KEY_WALLETS  = "kibangou_wallets";
const KEY_TXNS     = "kibangou_wallet_txns";
const KEY_DAILY    = "kibangou_daily_rewards";
const KEY_USERS    = "kibangou_users";
const KEY_MISSIONS_USERS = "kibangou_user_missions";
const ADMIN_COOKIE = "kibangou_admin";
const COOKIE_SESSION = "kibangou_session";

const DEFAULT_CONFIG = {
  // Récompenses
  coinsPerRewardedAd:   10,
  maxRewardedAdsPerDay: 10,
  minAdDurationSec:     10,
  rewardedAdCooldownSec: 30,
  // Conversion
  conversionRates: [
    { coins: 20,  minutes: 15   },
    { coins: 50,  minutes: 45   },
    { coins: 100, minutes: 120  },
    { coins: 250, minutes: 360  },
    { coins: 500, minutes: 1440 }
  ],
  // Pub vidéo (IMA/VAST)
  imaEnabled:        false,
  imaAdTagUrl:       "",
  prerollEnabled:    true,
  midrollEnabled:    true,
  midrollIntervalMin: 30,
  liveAdIntervalMin: 45,
  // Pub display (Adsterra/Monetag)
  adsterraEnabled:   true,
  adsterraScriptUrl: "",
  monetagEnabled:    true,
  // Paramètres généraux
  adsEnabled:        true,
  updatedAt:         0
};

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const p of header.split(";")) {
    const i = p.indexOf("=");
    if (i <= 0) continue;
    out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}

function isAdmin(request) {
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const adminTok = verifyHmacToken(cookies[ADMIN_COOKIE]);
  if (adminTok?.role === "admin") return true;
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (adminEmail) {
    const uTok = verifyHmacToken(cookies[COOKIE_SESSION]);
    if (String(uTok?.email || "").toLowerCase() === adminEmail) return true;
  }
  const key = request.headers.get("x-internal-key") || "";
  return key && key === (process.env.ADMIN_KEY || "");
}

function corsHeaders(req) {
  return buildCorsHeaders(req, "GET, POST, OPTIONS");
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "config";
  const cors   = corsHeaders(request);

  // ── Config publique ──
  if (action === "config") {
    const cfg = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    return Response.json(cfg, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  // ── Statistiques admin ──
  if (action === "statistics") {
    if (!isAdmin(request)) return Response.json({ error: "Accès admin requis." }, { status: 401, headers: cors });

    const users   = Object.values(await storeGet(KEY_USERS, {}) || {});
    const wallets = await storeGet(KEY_WALLETS, {}) || {};
    const txns    = (await storeGet(KEY_TXNS, [])) || [];
    const daily   = await storeGet(KEY_DAILY, {}) || {};
    const userMissions = await storeGet(KEY_MISSIONS_USERS, {}) || {};
    const now     = Date.now();
    const today   = new Date().toISOString().slice(0, 10);

    // Totaux wallet
    const allWallets   = Object.values(wallets);
    const totalCoins   = allWallets.reduce((s, w) => s + (w.coins || 0), 0);
    const totalEarned  = allWallets.reduce((s, w) => s + (w.earned || 0), 0);
    const totalSpent   = allWallets.reduce((s, w) => s + (w.spent || 0), 0);
    const totalMinutes = allWallets.reduce((s, w) => s + (w.viewingMinutes || 0), 0);

    // Transactions du jour
    const todayTxns   = txns.filter(t => t.ts && new Date(t.ts).toISOString().slice(0, 10) === today);
    const todayCoins  = todayTxns.filter(t => t.coins > 0).reduce((s, t) => s + t.coins, 0);
    const rewardedAds = txns.filter(t => t.type === "rewarded_ad").length;
    const redeems     = txns.filter(t => t.type === "redeem").length;
    const missionClaims = txns.filter(t => t.type === "mission").length;
    const dailyBonuses  = txns.filter(t => t.type === "daily_bonus").length;

    // Utilisateurs actifs
    const premiumUsers  = users.filter(u => (u.noAdsVipUntil || 0) > now || (u.adultVipUntil || 0) > now).length;
    const freeUsers     = users.length - premiumUsers;
    const activeToday   = Object.values(daily).filter(d => d.lastClaim === today).length;

    return Response.json(
      {
        users:    { total: users.length, premium: premiumUsers, free: freeUsers, activeToday },
        coins:    { total: totalCoins, earned: totalEarned, spent: totalSpent, todayEarned: todayCoins },
        time:     { totalMinutes },
        ads:      { rewardedAds, redeems },
        missions: { claims: missionClaims },
        daily:    { bonuses: dailyBonuses },
        recentTxns: txns.slice(0, 20)
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}

export async function POST(request) {
  const cors = corsHeaders(request);
  if (!isAdmin(request)) return Response.json({ error: "Accès admin requis." }, { status: 401, headers: cors });

  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ error: "Payload invalide." }, { status: 400, headers: cors });

  const current = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
  const next    = { ...current, ...body, updatedAt: Date.now() };

  // Validation
  next.coinsPerRewardedAd    = Math.max(1,   Math.min(1000, Number(next.coinsPerRewardedAd) || 10));
  next.maxRewardedAdsPerDay  = Math.max(1,   Math.min(100,  Number(next.maxRewardedAdsPerDay) || 10));
  next.minAdDurationSec      = Math.max(5,   Math.min(300,  Number(next.minAdDurationSec) || 10));
  next.midrollIntervalMin    = Math.max(5,   Math.min(120,  Number(next.midrollIntervalMin) || 30));
  next.liveAdIntervalMin     = Math.max(10,  Math.min(180,  Number(next.liveAdIntervalMin) || 45));

  if (Array.isArray(body.conversionRates)) {
    next.conversionRates = body.conversionRates
      .filter(r => r.coins > 0 && r.minutes > 0)
      .map(r => ({ coins: Number(r.coins), minutes: Number(r.minutes) }));
  }

  await storeSet(KEY_MON_CFG, next);
  return Response.json({ ok: true, config: next }, { headers: { ...cors, "Cache-Control": "no-store" } });
}
