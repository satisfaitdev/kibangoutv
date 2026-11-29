import crypto from "node:crypto";
import { storeGet, storeSet } from "./_store.js";
import { checkRateLimit, verifyHmacToken, buildCorsHeaders } from "./_security.js";

// ─── Clés Redis ───────────────────────────────────────────────────────────────
const KEY_WALLETS        = "kibangou_wallets";
const KEY_TXNS           = "kibangou_wallet_txns";
const KEY_SESSIONS       = "kibangou_ad_sessions";
const KEY_USERS          = "kibangou_users";
const KEY_MON_CFG        = "kibangou_monetization_cfg";
const KEY_DAILY          = "kibangou_daily_rewards";
const KEY_MISSIONS       = "kibangou_missions";
const KEY_USER_MISSIONS  = "kibangou_user_missions";

const COOKIE_SESSION     = "kibangou_session";
const ADMIN_COOKIE       = "kibangou_admin";
const MAX_TXNS           = 500;
const AD_SESSION_TTL     = 300;
const AD_SESSION_GRACE   = 120;

// ─── Configs par défaut ───────────────────────────────────────────────────────
const DEFAULT_CONFIG = {
  coinsPerRewardedAd:    10,
  maxRewardedAdsPerDay:  10,
  minAdDurationSec:      10,
  rewardedAdCooldownSec: 30,
  conversionRates: [
    { coins: 20,  minutes: 15   },
    { coins: 50,  minutes: 45   },
    { coins: 100, minutes: 120  },
    { coins: 250, minutes: 360  },
    { coins: 500, minutes: 1440 }
  ],
  imaEnabled:         false,
  imaAdTagUrl:        "",
  prerollEnabled:     true,
  midrollEnabled:     true,
  midrollIntervalMin: 30,
  liveAdIntervalMin:  45,
  adsterraEnabled:    true,
  monetagEnabled:     true,
  adsEnabled:         true,
  updatedAt:          0
};

const STREAK_REWARDS = [
  { day: 1, coins: 10,  label: "Jour 1"  },
  { day: 2, coins: 15,  label: "Jour 2"  },
  { day: 3, coins: 20,  label: "Jour 3"  },
  { day: 4, coins: 25,  label: "Jour 4"  },
  { day: 5, coins: 30,  label: "Jour 5"  },
  { day: 6, coins: 40,  label: "Jour 6"  },
  { day: 7, coins: 100, label: "Jour 7 🎉" }
];

const CHEST_REWARDS = [
  { type: "coins",   value: 5,   weight: 35, label: "5 coins"     },
  { type: "coins",   value: 10,  weight: 25, label: "10 coins"    },
  { type: "coins",   value: 20,  weight: 15, label: "20 coins"    },
  { type: "minutes", value: 15,  weight: 12, label: "15 min"      },
  { type: "minutes", value: 30,  weight: 8,  label: "30 min"      },
  { type: "coins",   value: 50,  weight: 4,  label: "50 coins 🎁" },
  { type: "minutes", value: 60,  weight: 1,  label: "1 heure 🌟"  }
];

const DEFAULT_MISSIONS = [
  { id: "daily_login",      name: "Connexion quotidienne",      desc: "Connectez-vous chaque jour.",                       coins: 10,  limitPerDay: 1, limitTotal: 0, active: true, type: "auto"     },
  { id: "watch_ad_1",       name: "Regarder 1 publicité",       desc: "Regardez une pub récompensée.",                     coins: 10,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded" },
  { id: "watch_ad_3",       name: "Regarder 3 publicités",      desc: "Regardez 3 pubs récompensées en une journée.",      coins: 35,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded3"},
  { id: "watch_ad_5",       name: "Regarder 5 publicités",      desc: "Regardez 5 pubs récompensées en une journée.",      coins: 65,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded5"},
  { id: "complete_profile", name: "Compléter son profil",       desc: "Ajoutez votre premier profil Netflix-style.",       coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "profile"  },
  { id: "referral_invite",  name: "Inviter un ami",             desc: "Votre code parrainage a été utilisé.",              coins: 100, limitPerDay: 0, limitTotal: 0, active: true, type: "referral" },
  { id: "referral_active",  name: "Ami actif",                  desc: "Un ami parrainé a regardé du contenu.",             coins: 200, limitPerDay: 0, limitTotal: 0, active: true, type: "referral2"},
  { id: "join_whatsapp",    name: "Rejoindre WhatsApp",         desc: "Rejoignez le groupe WhatsApp officiel KibangouTV.", coins: 30,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"   },
  { id: "follow_facebook",  name: "Suivre sur Facebook",        desc: "Suivez la page Facebook KibangouTV.",               coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"   },
  { id: "follow_tiktok",    name: "Suivre sur TikTok",          desc: "Suivez le compte TikTok KibangouTV.",               coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"   },
  { id: "streak_7",         name: "7 jours consécutifs",        desc: "Connectez-vous 7 jours de suite.",                  coins: 100, limitPerDay: 0, limitTotal: 0, active: true, type: "streak"   }
];

// ─── Helpers partagés ─────────────────────────────────────────────────────────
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
  return Boolean(key && key === (process.env.ADMIN_KEY || ""));
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

function yesterdayUTC() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function corsHeaders(req) {
  return buildCorsHeaders(req, "GET, POST, OPTIONS");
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
  const normalized = {
    ...txn,
    amount: txn.amount != null ? txn.amount : (txn.coins != null ? txn.coins : 0),
    coins: txn.coins != null ? txn.coins : (txn.amount != null ? txn.amount : 0),
    date: txn.date || txn.ts || Date.now(),
    ts: txn.ts || txn.date || Date.now(),
    description: txn.description || txn.note || txn.type || "Transaction",
    note: txn.note || txn.description || txn.type || "Transaction"
  };
  list.unshift(normalized);
  await storeSet(KEY_TXNS, list.slice(0, MAX_TXNS));
}

async function creditCoins(email, amount, note, type, ref) {
  const wallet  = await getWallet(email);
  wallet.coins  = (wallet.coins || 0) + amount;
  wallet.earned = (wallet.earned || 0) + amount;
  await saveWallet(email, wallet);

  await appendTxn({
    id: `tx_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
    email, type, coins: +amount, amount: +amount, note, description: note, ref, ts: Date.now(), date: Date.now()
  });
  return wallet.coins;
}

async function creditMinutes(email, minutes, note, ref) {
  const wallet = await getWallet(email);
  wallet.viewingMinutes = (wallet.viewingMinutes || 0) + minutes;
  await saveWallet(email, wallet);

  const users = await storeGet(KEY_USERS, {});
  if (users[email]) {
    users[email].adFreeUntil = Math.max(Date.now(), users[email].adFreeUntil || 0) + minutes * 60000;
    await storeSet(KEY_USERS, users);
  }

  await appendTxn({
    id: `txm_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
    email, type: "minutes_bonus", coins: 0, minutes, note, ref, ts: Date.now()
  });
}

function pickChestReward() {
  const total = CHEST_REWARDS.reduce((s, r) => s + r.weight, 0);
  let pick    = Math.floor(Math.random() * total);
  for (const r of CHEST_REWARDS) {
    pick -= r.weight;
    if (pick < 0) return r;
  }
  return CHEST_REWARDS[0];
}

// ─── OPTIONS ──────────────────────────────────────────────────────────────────
export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

// ─── ROUTEUR GET ──────────────────────────────────────────────────────────────
export async function GET(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const path   = url.pathname;
  const sub    = url.searchParams.get("sub") || "";
  const action = url.searchParams.get("action") || "";
  const cors   = corsHeaders(request);

  // 1. ROUTE /api/daily
  if (path.includes("/daily") || sub === "daily") {
    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email  = String(session.email).toLowerCase();
    const daily  = (await storeGet(KEY_DAILY, {})) || {};
    const rec    = daily[email] || { streak: 0, lastClaim: "", lastChest: "" };
    const today  = todayUTC();

    const streakActive   = rec.lastClaim === yesterdayUTC() || rec.lastClaim === today;
    const currentStreak  = streakActive ? (rec.streak || 1) : 1;
    const dayInCycle     = ((currentStreak - 1) % 7) + 1;
    const reward         = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];
    const alreadyClaimed = rec.lastClaim === today;
    const chestClaimed   = rec.lastChest === today;

    return Response.json(
      {
        streak: rec.streak || 0,
        currentStreak,
        dayInCycle,
        reward,
        alreadyClaimed,
        chestClaimed,
        nextReward: STREAK_REWARDS.find(r => r.day === (dayInCycle % 7) + 1),
        schedule:   STREAK_REWARDS,
        chestOdds:  CHEST_REWARDS.map(r => ({ ...r, probability: Math.round((r.weight / 100) * 100) }))
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // 2. ROUTE /api/missions
  if (path.includes("/missions") || sub === "missions") {
    const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
    const session  = getSession(request);
    const email    = session?.email ? String(session.email).toLowerCase() : null;

    if (!email) {
      return Response.json({ missions: missions.filter(m => m.active) }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }

    const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
    const userMap      = userMissions[email] || {};
    const today        = todayUTC();

    const enriched = missions.filter(m => m.active).map(m => {
      const rec        = userMap[m.id] || {};
      const todayCount = rec.lastDate === today ? (rec.dailyCount || 0) : 0;
      const totalCount = rec.totalCount || 0;
      const dailyDone  = m.limitPerDay > 0 && todayCount >= m.limitPerDay;
      const totalDone  = m.limitTotal > 0  && totalCount >= m.limitTotal;
      return { ...m, claimedToday: dailyDone, claimedTotal: totalDone, totalCount, lastClaimedAt: rec.lastClaimedAt || null };
    });

    return Response.json({ missions: enriched }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  // 3. ROUTE /api/monetization
  if (path.includes("/monetization") || sub === "monetization") {
    if (action === "statistics") {
      if (!isAdmin(request)) return Response.json({ error: "Accès admin requis." }, { status: 401, headers: cors });

      const users   = Object.values((await storeGet(KEY_USERS, {})) || {});
      const wallets = (await storeGet(KEY_WALLETS, {})) || {};
      const txns    = (await storeGet(KEY_TXNS, [])) || [];
      const daily   = (await storeGet(KEY_DAILY, {})) || {};
      const now     = Date.now();
      const today   = todayUTC();

      const allWallets   = Object.values(wallets);
      const totalCoins   = allWallets.reduce((s, w) => s + (w.coins || 0), 0);
      const totalEarned  = allWallets.reduce((s, w) => s + (w.earned || 0), 0);
      const totalSpent   = allWallets.reduce((s, w) => s + (w.spent || 0), 0);
      const totalMinutes = allWallets.reduce((s, w) => s + (w.viewingMinutes || 0), 0);

      const todayTxns    = txns.filter(t => t.ts && new Date(t.ts).toISOString().slice(0, 10) === today);
      const todayCoins   = todayTxns.filter(t => t.coins > 0).reduce((s, t) => s + t.coins, 0);
      const rewardedAds  = txns.filter(t => t.type === "rewarded_ad").length;
      const redeems      = txns.filter(t => t.type === "redeem").length;
      const missionClaims = txns.filter(t => t.type === "mission").length;
      const dailyBonuses  = txns.filter(t => t.type === "daily_bonus").length;

      const premiumUsers = users.filter(u => (u.noAdsVipUntil || 0) > now || (u.adultVipUntil || 0) > now).length;
      const freeUsers    = users.length - premiumUsers;
      const activeToday  = Object.values(daily).filter(d => d.lastClaim === today).length;

      return Response.json(
        {
          users:      { total: users.length, premium: premiumUsers, free: freeUsers, activeToday },
          coins:      { total: totalCoins, earned: totalEarned, spent: totalSpent, todayEarned: todayCoins },
          time:       { totalMinutes },
          ads:        { rewardedAds, redeems },
          missions:   { claims: missionClaims },
          daily:      { bonuses: dailyBonuses },
          recentTxns: txns.slice(0, 20)
        },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    const cfg = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    return Response.json(cfg, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  // 4. ROUTE /api/rewards (standard)
  if (action === "config") {
    const cfg = await storeGet(KEY_MON_CFG, DEFAULT_CONFIG);
    return Response.json({ ...DEFAULT_CONFIG, ...cfg }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  const session = getSession(request);
  if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });
  const email = String(session.email).toLowerCase();

  if (action === "wallet" || !action) {
    const wallet = await getWallet(email);
    const rawTxns = ((await storeGet(KEY_TXNS, [])) || []).filter(t => t.email === email).slice(0, 50);
    const txns = rawTxns.map(t => ({
      ...t,
      amount: t.amount != null ? t.amount : (t.coins != null ? t.coins : 0),
      coins: t.coins != null ? t.coins : (t.amount != null ? t.amount : 0),
      date: t.date || t.ts || Date.now(),
      ts: t.ts || t.date || Date.now(),
      description: t.description || t.note || t.type || "Transaction",
      note: t.note || t.description || t.type || "Transaction"
    }));
    const cfg    = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    return Response.json(
      { wallet, transactions: txns, conversionRates: cfg.conversionRates },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "history") {
    const all  = (await storeGet(KEY_TXNS, [])) || [];
    const mine = all.filter(t => t.email === email).slice(0, 100).map(t => ({
      ...t,
      amount: t.amount != null ? t.amount : (t.coins != null ? t.coins : 0),
      coins: t.coins != null ? t.coins : (t.amount != null ? t.amount : 0),
      date: t.date || t.ts || Date.now(),
      ts: t.ts || t.date || Date.now(),
      description: t.description || t.note || t.type || "Transaction",
      note: t.note || t.description || t.type || "Transaction"
    }));
    return Response.json({ transactions: mine }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}

// ─── ROUTEUR POST ─────────────────────────────────────────────────────────────
export async function POST(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const path   = url.pathname;
  const sub    = url.searchParams.get("sub") || "";
  const action = url.searchParams.get("action") || "";
  const cors   = corsHeaders(request);

  // 1. ROUTE /api/daily
  if (path.includes("/daily") || sub === "daily") {
    const rl = checkRateLimit(request, "daily_claim", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const daily = (await storeGet(KEY_DAILY, {})) || {};
    const rec   = daily[email] || { streak: 0, lastClaim: "", lastChest: "" };
    const today = todayUTC();
    const yest  = yesterdayUTC();

    if (action === "claim" || !action) {
      if (rec.lastClaim === today) {
        return Response.json({ error: "Bonus quotidien déjà réclamé.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const continued  = rec.lastClaim === yest;
      const newStreak  = continued ? (rec.streak || 1) + 1 : 1;
      const dayInCycle = ((newStreak - 1) % 7) + 1;
      const reward     = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];

      const txnRef = `daily_${email}_${today}`;
      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (txns.find(t => t.ref === txnRef)) {
        return Response.json({ error: "Déjà réclamé.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const newBalance = await creditCoins(email, reward.coins, `Bonus quotidien ${reward.label}`, "daily_bonus", txnRef);
      daily[email] = { ...rec, streak: newStreak, lastClaim: today };
      await storeSet(KEY_DAILY, daily);

      return Response.json(
        {
          ok: true,
          coinsEarned: reward.coins,
          newBalance,
          streak:     newStreak,
          dayInCycle,
          reward,
          nextReward: STREAK_REWARDS.find(r => r.day === (dayInCycle % 7) + 1)
        },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    if (action === "chest") {
      if (rec.lastChest === today) {
        return Response.json({ error: "Coffre déjà ouvert aujourd'hui.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const txnRef = `chest_${email}_${today}`;
      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (txns.find(t => t.ref === txnRef)) {
        return Response.json({ error: "Coffre déjà ouvert.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const prize = pickChestReward();
      let   newBalance = (await storeGet(KEY_WALLETS, {}))[email]?.coins || 0;

      if (prize.type === "coins") {
        newBalance = await creditCoins(email, prize.value, `Coffre quotidien : ${prize.label}`, "chest", txnRef);
      } else if (prize.type === "minutes") {
        await creditMinutes(email, prize.value, `Coffre quotidien : ${prize.label}`, txnRef);
      }

      daily[email] = { ...rec, lastChest: today };
      await storeSet(KEY_DAILY, daily);

      return Response.json({ ok: true, prize, newBalance }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }

    return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
  }

  // 2. ROUTE /api/missions
  if (path.includes("/missions") || sub === "missions") {
    if (action === "claim" || !action) {
      const rl = checkRateLimit(request, "mission_claim", 20, 60_000);
      if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

      const session = getSession(request);
      if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

      const email = String(session.email).toLowerCase();
      const body  = await request.json().catch(() => ({}));
      const { missionId } = body;

      if (!missionId) return Response.json({ error: "missionId requis." }, { status: 400, headers: cors });

      const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
      const mission  = missions.find(m => m.id === missionId);
      if (!mission || !mission.active) return Response.json({ error: "Mission introuvable ou inactive." }, { status: 404, headers: cors });

      const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
      if (!userMissions[email]) userMissions[email] = {};
      const rec   = userMissions[email][missionId] || {};
      const today = todayUTC();

      if (mission.limitTotal > 0 && (rec.totalCount || 0) >= mission.limitTotal) {
        return Response.json({ error: "Mission déjà complétée.", alreadyClaimed: true }, { status: 409, headers: cors });
      }
      const todayCount = rec.lastDate === today ? (rec.dailyCount || 0) : 0;
      if (mission.limitPerDay > 0 && todayCount >= mission.limitPerDay) {
        return Response.json({ error: "Mission déjà complétée aujourd'hui.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const txnRef = `mission_${missionId}_${email}_${today}`;
      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (txns.find(t => t.ref === txnRef)) {
        return Response.json({ error: "Récompense déjà créditée.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const newBalance = await creditCoins(email, mission.coins, `Mission : ${mission.name}`, "mission", txnRef);
      userMissions[email][missionId] = {
        lastDate:      today,
        dailyCount:    todayCount + 1,
        totalCount:    (rec.totalCount || 0) + 1,
        lastClaimedAt: Date.now()
      };
      await storeSet(KEY_USER_MISSIONS, userMissions);

      return Response.json(
        { ok: true, coinsEarned: mission.coins, newBalance, mission: mission.name },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    if (action === "admin_save") {
      if (!isAdmin(request)) return Response.json({ error: "Non autorisé." }, { status: 403, headers: cors });
      const body     = await request.json().catch(() => ({}));
      const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
      const id       = body.id || `mission_${Date.now()}`;
      const idx      = missions.findIndex(m => m.id === id);
      const entry    = {
        id, name: String(body.name || "").slice(0, 80),
        desc: String(body.desc || "").slice(0, 200),
        coins: Math.max(1, Number(body.coins) || 10),
        limitPerDay: Number(body.limitPerDay) || 0,
        limitTotal:  Number(body.limitTotal) || 0,
        active: body.active !== false,
        type:   String(body.type || "manual").slice(0, 32),
        imageUrl: String(body.imageUrl || "").slice(0, 300),
        linkUrl:  String(body.linkUrl || "").slice(0, 300),
        updatedAt: Date.now()
      };
      if (idx >= 0) missions[idx] = entry; else missions.push(entry);
      await storeSet(KEY_MISSIONS, missions);
      return Response.json({ ok: true, mission: entry }, { headers: cors });
    }

    return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
  }

  // 3. ROUTE /api/monetization
  if (path.includes("/monetization") || sub === "monetization") {
    if (!isAdmin(request)) return Response.json({ error: "Accès admin requis." }, { status: 401, headers: cors });
    const body    = await request.json().catch(() => null);
    if (!body) return Response.json({ error: "Payload invalide." }, { status: 400, headers: cors });

    const current = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const next    = { ...current, ...body, updatedAt: Date.now() };

    next.coinsPerRewardedAd   = Math.max(1,  Math.min(1000, Number(next.coinsPerRewardedAd) || 10));
    next.maxRewardedAdsPerDay = Math.max(1,  Math.min(100,  Number(next.maxRewardedAdsPerDay) || 10));
    next.minAdDurationSec     = Math.max(5,  Math.min(300,  Number(next.minAdDurationSec) || 10));
    next.midrollIntervalMin   = Math.max(5,  Math.min(120,  Number(next.midrollIntervalMin) || 30));
    next.liveAdIntervalMin    = Math.max(10, Math.min(180,  Number(next.liveAdIntervalMin) || 45));

    if (Array.isArray(body.conversionRates)) {
      next.conversionRates = body.conversionRates
        .filter(r => r.coins > 0 && r.minutes > 0)
        .map(r => ({ coins: Number(r.coins), minutes: Number(r.minutes) }));
    }

    await storeSet(KEY_MON_CFG, next);
    return Response.json({ ok: true, config: next }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  // 4. ROUTE /api/rewards (standard)
  if (action === "ad_session_start") {
    const rl = checkRateLimit(request, "ad_start", 20, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email      = String(session.email).toLowerCase();
    const cfg        = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const wallet     = await getWallet(email);
    const today      = todayUTC();
    const dailyCount = wallet.dailyAdsDate === today ? (wallet.dailyAdsWatched || 0) : 0;

    if (dailyCount >= cfg.maxRewardedAdsPerDay) {
      return Response.json(
        { error: `Limite atteinte : ${cfg.maxRewardedAdsPerDay} pubs par jour.`, limitReached: true },
        { status: 429, headers: cors }
      );
    }

    const body      = await request.json().catch(() => ({}));
    const adType    = String(body.adType || "rewarded").slice(0, 32);
    const sessionId = `ads_${crypto.randomBytes(12).toString("hex")}`;
    const nonce     = crypto.randomBytes(8).toString("hex");

    const sessions  = await storeGet(KEY_SESSIONS, {});
    sessions[sessionId] = {
      email, adType, nonce,
      startedAt: Date.now(),
      expiresAt: Date.now() + (AD_SESSION_TTL + AD_SESSION_GRACE) * 1000,
      verified:  false
    };
    await storeSet(KEY_SESSIONS, sessions);

    return Response.json(
      {
        sessionId, nonce,
        coinsReward:    cfg.coinsPerRewardedAd,
        expiresIn:      AD_SESSION_TTL,
        dailyRemaining: cfg.maxRewardedAdsPerDay - dailyCount
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ad_session_verify") {
    const rl = checkRateLimit(request, "ad_verify", 15, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body  = await request.json().catch(() => ({}));
    const { sessionId, nonce, durationSec } = body;

    if (!sessionId || !nonce) return Response.json({ error: "sessionId et nonce requis." }, { status: 400, headers: cors });

    const sessions = await storeGet(KEY_SESSIONS, {});
    const adSess   = sessions[sessionId];

    if (!adSess) return Response.json({ error: "Session introuvable ou expirée." }, { status: 404, headers: cors });
    if (adSess.email !== email) return Response.json({ error: "Session invalide." }, { status: 403, headers: cors });
    if (adSess.nonce !== nonce) return Response.json({ error: "Nonce invalide." }, { status: 403, headers: cors });
    if (adSess.verified) return Response.json({ error: "Récompense déjà créditée.", alreadyCredited: true }, { status: 409, headers: cors });
    if (Date.now() > adSess.expiresAt) return Response.json({ error: "Session expirée." }, { status: 410, headers: cors });

    const cfg = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const dur = Number(durationSec) || 0;
    const minRequired = Math.max(5, (cfg.minAdDurationSec || 10) - 2);
    if (dur < minRequired) {
      return Response.json({ error: `Durée insuffisante (${minRequired}s min).` }, { status: 400, headers: cors });
    }

    sessions[sessionId].verified   = true;
    sessions[sessionId].verifiedAt = Date.now();
    await storeSet(KEY_SESSIONS, sessions);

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

    await appendTxn({
      id: `rwd_${sessionId}`, email, type: "rewarded_ad", coins: +reward, amount: +reward,
      note: `Pub récompensée (${adSess.adType || "rewarded"})`, description: "Pub récompensée", ts: Date.now(), date: Date.now()
    });

    return Response.json(
      {
        ok: true,
        success: true,
        coinsEarned:     reward,
        coinsAwarded:    reward,
        newBalance:      wallet.coins,
        dailyAdsWatched: wallet.dailyAdsWatched,
        dailyRemaining:  Math.max(0, cfg.maxRewardedAdsPerDay - wallet.dailyAdsWatched)
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "bet_place") {
    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise pour parier." }, { status: 401, headers: cors });
    const email = String(session.email).toLowerCase();
    const body = await request.json().catch(() => ({}));
    const { stake, selections, totalOdds, ticketId } = body;
    const stakeCoins = Math.max(1, Number(stake) || 10);

    const wallet = await getWallet(email);
    if ((wallet.coins || 0) < stakeCoins) {
      return Response.json({ error: `Solde insuffisant (${wallet.coins || 0} coins disponibles).`, balance: wallet.coins || 0 }, { status: 400, headers: cors });
    }

    wallet.coins = (wallet.coins || 0) - stakeCoins;
    wallet.spent = (wallet.spent || 0) + stakeCoins;
    await saveWallet(email, wallet);

    const tId = ticketId || `ticket_${Date.now()}`;
    const selCount = Array.isArray(selections) ? selections.length : 1;
    const note = `Pari sportif #${tId.slice(-6)} (${selCount} match${selCount > 1 ? 's' : ''} • Cote ${totalOdds || '1.00'})`;

    await appendTxn({
      id: `bet_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      email,
      type: "bet_placed",
      coins: -stakeCoins,
      amount: -stakeCoins,
      note,
      description: note,
      ts: Date.now(),
      date: Date.now()
    });

    return Response.json({
      ok: true,
      success: true,
      newBalance: wallet.coins,
      ticketId: tId
    }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "redeem") {
    const rl = checkRateLimit(request, "redeem", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body  = await request.json().catch(() => ({}));
    const coins = Number(body.coins) || 0;

    if (coins <= 0) return Response.json({ error: "Montant invalide." }, { status: 400, headers: cors });

    const cfg  = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const rate = (cfg.conversionRates || DEFAULT_CONFIG.conversionRates).find(r => r.coins === coins);

    if (!rate) return Response.json({ error: "Montant invalide dans la grille.", validRates: cfg.conversionRates }, { status: 400, headers: cors });

    const wallet = await getWallet(email);
    if ((wallet.coins || 0) < coins) {
      return Response.json({ error: `Solde insuffisant (${wallet.coins} coins disponibles).`, balance: wallet.coins }, { status: 400, headers: cors });
    }

    wallet.coins          = wallet.coins - coins;
    wallet.spent          = (wallet.spent || 0) + coins;
    wallet.viewingMinutes = (wallet.viewingMinutes || 0) + rate.minutes;
    await saveWallet(email, wallet);

    const users = await storeGet(KEY_USERS, {});
    if (users[email]) {
      users[email].adFreeUntil = Math.max(Date.now(), users[email].adFreeUntil || 0) + rate.minutes * 60000;
      await storeSet(KEY_USERS, users);
    }

    await appendTxn({
      id: `rdm_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
      email, type: "redeem", coins: -coins, note: `Conversion ${coins} coins → ${rate.minutes} min`, ts: Date.now()
    });

    return Response.json(
      {
        ok: true,
        coinsSpent:        coins,
        minutesAdded:      rate.minutes,
        newBalance:        wallet.coins,
        newViewingMinutes: wallet.viewingMinutes
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "credit_coins") {
    if (!isAdmin(request)) return Response.json({ error: "Non autorisé." }, { status: 403, headers: cors });

    const body   = await request.json().catch(() => ({}));
    const email  = String(body.email || "").toLowerCase();
    const amount = Number(body.amount) || 0;
    const note   = String(body.note || "Récompense").slice(0, 120);
    const type   = String(body.type || "reward").slice(0, 32);
    const ref    = String(body.ref || "").slice(0, 64);

    if (!email || amount <= 0) return Response.json({ error: "email et amount requis." }, { status: 400, headers: cors });

    if (ref) {
      const existing = ((await storeGet(KEY_TXNS, [])) || []).find(t => t.ref === ref);
      if (existing) return Response.json({ ok: true, alreadyCredited: true, balance: (await getWallet(email)).coins }, { headers: cors });
    }

    const wallet = await getWallet(email);
    wallet.coins  = (wallet.coins || 0) + amount;
    wallet.earned = (wallet.earned || 0) + amount;
    await saveWallet(email, wallet);

    await appendTxn({
      id: `cr_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
      email, type, coins: +amount, note, ref, ts: Date.now()
    });

    return Response.json({ ok: true, coinsAdded: amount, newBalance: wallet.coins }, { headers: cors });
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}
