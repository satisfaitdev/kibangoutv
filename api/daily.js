import crypto from "node:crypto";
import { storeGet, storeSet } from "./_store.js";
import { checkRateLimit, verifyHmacToken, buildCorsHeaders } from "./_security.js";

const KEY_DAILY   = "kibangou_daily_rewards";
const KEY_WALLETS = "kibangou_wallets";
const KEY_TXNS    = "kibangou_wallet_txns";
const COOKIE_SESSION = "kibangou_session";

// Barème 7 jours (jour 1 à 7, se répète)
const STREAK_REWARDS = [
  { day: 1, coins: 10,  label: "Jour 1"  },
  { day: 2, coins: 15,  label: "Jour 2"  },
  { day: 3, coins: 20,  label: "Jour 3"  },
  { day: 4, coins: 25,  label: "Jour 4"  },
  { day: 5, coins: 30,  label: "Jour 5"  },
  { day: 6, coins: 40,  label: "Jour 6"  },
  { day: 7, coins: 100, label: "Jour 7 🎉" }
];

// Coffre quotidien — probabilités (poids total = 100)
const CHEST_REWARDS = [
  { type: "coins",   value: 5,   weight: 35, label: "5 coins"       },
  { type: "coins",   value: 10,  weight: 25, label: "10 coins"      },
  { type: "coins",   value: 20,  weight: 15, label: "20 coins"      },
  { type: "minutes", value: 15,  weight: 12, label: "15 min"        },
  { type: "minutes", value: 30,  weight: 8,  label: "30 min"        },
  { type: "coins",   value: 50,  weight: 4,  label: "50 coins 🎁"   },
  { type: "minutes", value: 60,  weight: 1,  label: "1 heure 🌟"    }
];

function pickChestReward() {
  const total  = CHEST_REWARDS.reduce((s, r) => s + r.weight, 0);
  let   pick   = Math.floor(Math.random() * total);
  for (const r of CHEST_REWARDS) {
    pick -= r.weight;
    if (pick < 0) return r;
  }
  return CHEST_REWARDS[0];
}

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

async function creditCoins(email, amount, note, type, ref) {
  const wallets     = await storeGet(KEY_WALLETS, {});
  const wallet      = wallets[email] || { coins: 0, earned: 0, spent: 0, viewingMinutes: 0 };
  wallet.coins      = (wallet.coins || 0) + amount;
  wallet.earned     = (wallet.earned || 0) + amount;
  wallets[email]    = wallet;
  await storeSet(KEY_WALLETS, wallets);

  const txns = (await storeGet(KEY_TXNS, [])) || [];
  txns.unshift({ id: `d_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`, email, type, coins: +amount, note, ref, ts: Date.now() });
  await storeSet(KEY_TXNS, txns.slice(0, 500));
  return wallet.coins;
}

async function creditMinutes(email, minutes, note, ref) {
  const wallets           = await storeGet(KEY_WALLETS, {});
  const wallet            = wallets[email] || { coins: 0, earned: 0, spent: 0, viewingMinutes: 0 };
  wallet.viewingMinutes   = (wallet.viewingMinutes || 0) + minutes;
  wallets[email]          = wallet;
  await storeSet(KEY_WALLETS, wallets);

  // Appliquer adFreeUntil sur le compte user
  const users = await storeGet("kibangou_users", {});
  if (users[email]) {
    users[email].adFreeUntil = Math.max(Date.now(), users[email].adFreeUntil || 0) + minutes * 60000;
    await storeSet("kibangou_users", users);
  }

  const txns = (await storeGet(KEY_TXNS, [])) || [];
  txns.unshift({ id: `dm_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`, email, type: "minutes_bonus", coins: 0, minutes, note, ref, ts: Date.now() });
  await storeSet(KEY_TXNS, txns.slice(0, 500));
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request) {
  const cors    = corsHeaders(request);
  const session = getSession(request);
  if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

  const email  = String(session.email).toLowerCase();
  const daily  = (await storeGet(KEY_DAILY, {})) || {};
  const rec    = daily[email] || { streak: 0, lastClaim: "", lastChest: "", chestClaimed: false };
  const today  = todayUTC();

  const streakActive   = rec.lastClaim === yesterdayUTC() || rec.lastClaim === today;
  const currentStreak  = streakActive ? (rec.streak || 1) : 1;
  const dayInCycle     = ((currentStreak - 1) % 7) + 1;
  const reward         = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];
  const alreadyClaimed = rec.lastClaim === today;
  const chestClaimed   = rec.lastChest === today;

  return Response.json(
    {
      streak:        rec.streak || 0,
      currentStreak,
      dayInCycle,
      reward,
      alreadyClaimed,
      chestClaimed,
      nextReward:    STREAK_REWARDS.find(r => r.day === (dayInCycle % 7) + 1),
      schedule:      STREAK_REWARDS,
      chestOdds:     CHEST_REWARDS.map(r => ({ ...r, probability: Math.round((r.weight / 100) * 100) }))
    },
    { headers: { ...cors, "Cache-Control": "no-store" } }
  );
}

export async function POST(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "claim";
  const cors   = corsHeaders(request);

  const rl = checkRateLimit(request, "daily_claim", 10, 60_000);
  if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

  const session = getSession(request);
  if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

  const email = String(session.email).toLowerCase();
  const daily = (await storeGet(KEY_DAILY, {})) || {};
  const rec   = daily[email] || { streak: 0, lastClaim: "", lastChest: "" };
  const today = todayUTC();
  const yest  = yesterdayUTC();

  // ── Bonus quotidien (streak) ───────────────────────────────────────────────
  if (action === "claim") {
    if (rec.lastClaim === today) {
      return Response.json({ error: "Bonus quotidien déjà réclamé.", alreadyClaimed: true }, { status: 409, headers: cors });
    }

    // Calculer le streak
    const continued = rec.lastClaim === yest;
    const newStreak = continued ? (rec.streak || 1) + 1 : 1;
    const dayInCycle = ((newStreak - 1) % 7) + 1;
    const reward     = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];

    // Idempotence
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
        streak:      newStreak,
        dayInCycle,
        reward,
        nextReward:  STREAK_REWARDS.find(r => r.day === (dayInCycle % 7) + 1)
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // ── Coffre quotidien ──────────────────────────────────────────────────────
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

    return Response.json(
      { ok: true, prize, newBalance },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}
