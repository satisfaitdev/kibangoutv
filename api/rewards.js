import crypto from "node:crypto";
import {
  KEY_BET_TICKETS,
  KEY_REFERRALS,
  KEY_USERS,
  KEY_WALLETS,
  KEY_TXNS,
  KEY_WATCHPARTIES,
  createShareSlotForUser,
  creditWalletCoinsIdempotent,
  getAmbassadorPayoutSummary,
  getReferralStatsForUser,
  getShareStatusForUser,
  makeReferralCodeForEmail,
  recordReferralSignup,
  redeemShareTokenForUser,
  requestAmbassadorPayout,
  revokeShareSlotForUser,
  storeGet,
  storeSet
} from "./_store.js";
import { checkRateLimit, verifyHmacToken, buildCorsHeaders } from "./_security.js";

// ─── Clés Redis ───────────────────────────────────────────────────────────────
const KEY_SESSIONS       = "kibangou_ad_sessions";
const KEY_MON_CFG        = "kibangou_monetization_cfg";
const KEY_DAILY          = "kibangou_daily_rewards";
const KEY_MISSIONS       = "kibangou_missions";
const KEY_USER_MISSIONS  = "kibangou_user_missions";

const COOKIE_SESSION     = "kibangou_session";
const ADMIN_COOKIE       = "kibangou_admin";
const MAX_TXNS           = 500;
const AD_SESSION_TTL     = 300;
const AD_SESSION_GRACE   = 120;
const COOLDOWN_24H_MS    = 24 * 60 * 60 * 1000;

function normalizeWalletDailyAds(wallet, maxAdsPerDay, now = Date.now()) {
  const today = todayUTC();
  let count = Number(wallet.dailyAdsWatched || 0);
  let winStart = Number(wallet.dailyAdsWindowStartedAt || 0);
  let limitAt = Number(wallet.dailyAdsLimitReachedAt || 0);

  // Migration douce des anciennes entrées basées sur la date calendrier
  if (!winStart && count > 0) {
    if (wallet.dailyAdsDate === today) {
      winStart = now;
    } else {
      count = 0;
      limitAt = 0;
    }
  }

  // Réinitialisation stricte 24h après la limite atteinte (ou 24h après le début de fenêtre si non atteinte)
  if (limitAt > 0 && now - limitAt >= COOLDOWN_24H_MS) {
    count = 0;
    winStart = 0;
    limitAt = 0;
  } else if (!limitAt && winStart > 0 && now - winStart >= COOLDOWN_24H_MS) {
    count = 0;
    winStart = 0;
  }

  if (count >= maxAdsPerDay && !limitAt) {
    limitAt = winStart || now;
  }
  const adUnlockAt = limitAt > 0 && count >= maxAdsPerDay ? limitAt + COOLDOWN_24H_MS : 0;
  return {
    dailyAdsWatched: count,
    dailyAdsWindowStartedAt: winStart,
    dailyAdsLimitReachedAt: limitAt,
    adUnlockAt,
    cooldownRemainingMs: adUnlockAt > 0 ? Math.max(0, adUnlockAt - now) : 0
  };
}

function sanitizeWatchPartyMedia(rawMedia, fallback = null) {
  if (!rawMedia || typeof rawMedia !== "object") return fallback;
  return {
    ...(fallback && typeof fallback === "object" ? fallback : {}),
    kind: rawMedia.kind === "live" ? "live" : (fallback?.kind || "vod"),
    addonId: String(rawMedia.addonId ?? fallback?.addonId ?? "kibangou-direct").slice(0, 64),
    itemId: String(rawMedia.itemId ?? fallback?.itemId ?? "").slice(0, 180),
    type: String(rawMedia.type ?? fallback?.type ?? "video").slice(0, 24),
    title: String(rawMedia.title ?? fallback?.title ?? "Watch-Party").slice(0, 120),
    poster: String(rawMedia.poster ?? fallback?.poster ?? "").slice(0, 280),
    season: Number(rawMedia.season ?? fallback?.season ?? 0),
    episode: Number(rawMedia.episode ?? fallback?.episode ?? 0),
    xtreamId: String(rawMedia.xtreamId ?? fallback?.xtreamId ?? "").slice(0, 32),
    channelName: String(rawMedia.channelName ?? fallback?.channelName ?? "").slice(0, 120),
    channelGroup: String(rawMedia.channelGroup ?? fallback?.channelGroup ?? "").slice(0, 80),
    channelSrc: String(rawMedia.channelSrc ?? fallback?.channelSrc ?? "").slice(0, 220)
  };
}

function computeAuthoritativeAnchor(roomRec, now = Date.now()) {
  if (!roomRec || typeof roomRec !== "object") return null;
  const src = roomRec.anchor || roomRec.playback || {};
  const basePosition = Math.max(0, Number(src.basePosition ?? src.currentTime ?? 0));
  const rate = Number(src.rate || 1) || 1;
  const paused = Boolean(src.paused);
  const anchorServerMs = Number(src.anchorServerMs ?? src.updatedAt ?? now);
  const elapsedSec = paused ? 0 : Math.min(35, Math.max(0, (now - anchorServerMs) / 1000));
  return {
    seq: Number(src.seq || 1),
    hostClientId: String(roomRec.hostClientId || ""),
    hostName: String(roomRec.hostName || src.updatedBy || "Hôte"),
    paused,
    basePosition,
    rate,
    anchorServerMs,
    projectedTime: Math.max(0, basePosition + elapsedSec * rate)
  };
}

function computeFurthestPlayback(roomRec, now = Date.now()) {
  const parts = roomRec?.participants && typeof roomRec.participants === "object" ? roomRec.participants : {};
  const entries = [];
  for (const [k, p] of Object.entries(parts)) {
    if (!p || now - Number(p.updatedAt || 0) > 5 * 60_000) {
      delete parts[k];
      continue;
    }
    const baseTime = Math.max(0, Number(p.currentTime || 0));
    const rate = Number(p.rate || 1) || 1;
    const elapsedSec = p.paused ? 0 : Math.min(35, Math.max(0, (now - Number(p.updatedAt || now)) / 1000));
    entries.push({
      participantKey: k,
      userName: String(p.userName || "Membre"),
      currentTime: baseTime,
      projectedTime: baseTime + elapsedSec * rate,
      paused: Boolean(p.paused),
      rate,
      updatedAt: Number(p.updatedAt || now),
      isHost: Boolean(roomRec.hostClientId && k === String(roomRec.hostClientId).toLowerCase())
    });
  }
  const anchor = computeAuthoritativeAnchor(roomRec, now);
  if (anchor) {
    return {
      participantKey: anchor.hostClientId,
      userName: anchor.hostName,
      currentTime: anchor.basePosition,
      projectedTime: anchor.projectedTime,
      paused: anchor.paused,
      rate: anchor.rate,
      updatedAt: anchor.anchorServerMs,
      seq: anchor.seq,
      isHost: true
    };
  }
  entries.sort((a, b) => b.projectedTime - a.projectedTime || b.updatedAt - a.updatedAt);
  return entries[0] || null;
}

// ─── Configs par défaut ───────────────────────────────────────────────────────
const KEY_SOCIAL_VISITS = "kibangou_social_visits";
const DEFAULT_CONFIG = {
  coinsPerRewardedAd:    10,
  maxRewardedAdsPerDay:  20,
  minAdDurationSec:      5,
  rewardedAdCooldownSec: 5,
  adUnlockMinutes:       10,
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
  { id: "daily_login",      name: "Connexion quotidienne",      desc: "Bonus de connexion toutes les 24h.",                coins: 10,  limitPerDay: 1, limitTotal: 0, active: true, type: "auto"     },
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

function getOrigin(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const fwdProto = request.headers.get("x-forwarded-proto");
  const fwdHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (fwdHost) {
    return `${fwdProto || "https"}://${fwdHost}`;
  }
  return url.origin;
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
  const url    = new URL(request.url, "https://kibangoutv.online");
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
    const rec    = daily[email] || { streak: 0, lastClaim: "", lastChest: "", lastClaimAt: 0, lastChestAt: 0 };
    const wallet = await getWallet(email);
    const now    = Date.now();
    const today  = todayUTC();

    let lastClaimAt = Math.max(Number(rec.lastClaimAt || 0), Number(wallet.dailyBonusLastClaimAt || 0));
    if (!lastClaimAt && rec.lastClaim === today) lastClaimAt = now;
    let lastChestAt = Math.max(Number(rec.lastChestAt || 0), Number(wallet.dailyChestLastClaimAt || 0));
    if (!lastChestAt && rec.lastChest === today) lastChestAt = now;

    const alreadyClaimed = lastClaimAt > 0 && (now - lastClaimAt) < COOLDOWN_24H_MS;
    const chestClaimed   = lastChestAt > 0 && (now - lastChestAt) < COOLDOWN_24H_MS;
    const unlockAt       = alreadyClaimed ? lastClaimAt + COOLDOWN_24H_MS : 0;
    const chestUnlockAt  = chestClaimed ? lastChestAt + COOLDOWN_24H_MS : 0;

    const streakActive   = (lastClaimAt > 0 && (now - lastClaimAt) <= 48 * 3600_000) || rec.lastClaim === yesterdayUTC() || rec.lastClaim === today;
    const currentStreak  = streakActive ? (rec.streak || 1) : 1;
    const dayInCycle     = ((currentStreak - 1) % 7) + 1;
    const reward         = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];

    return Response.json(
      {
        streak: rec.streak || 0,
        currentStreak,
        dayInCycle,
        reward,
        alreadyClaimed,
        chestClaimed,
        canClaim: !alreadyClaimed,
        canChest: !chestClaimed,
        unlockAt,
        chestUnlockAt,
        cooldownRemainingMs: unlockAt > 0 ? Math.max(0, unlockAt - now) : 0,
        chestCooldownRemainingMs: chestUnlockAt > 0 ? Math.max(0, chestUnlockAt - now) : 0,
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
      return Response.json(
        { missions: missions.filter(m => m.active).map(m => ({ ...m, description: m.desc, reward: m.coins })) },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
    const userMap      = userMissions[email] || {};
    const now          = Date.now();
    const today        = todayUTC();
    const wallet       = await getWallet(email);
    const cfg          = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const maxRewardedAdsPerDay = Math.max(20, Number(cfg.maxRewardedAdsPerDay) || 20);
    const adState      = normalizeWalletDailyAds(wallet, maxRewardedAdsPerDay, now);
    const dailyAdsWatched = adState.dailyAdsWatched;
    const socialMap    = (await storeGet(KEY_SOCIAL_VISITS, {})) || {};
    const socialVisits = socialMap[email] || { whatsapp: false, facebook: false, tiktok: false };
    const allSocialDone = Boolean(socialVisits.whatsapp && socialVisits.facebook && socialVisits.tiktok);
    const socialProgress = [socialVisits.tiktok, socialVisits.facebook, socialVisits.whatsapp].filter(Boolean).length;

    const profilesList = (await storeGet(`kibangou_profiles_${email}`, [])) || [];
    const profileCompleted = Array.isArray(profilesList) && profilesList.some(
      (p) => p && (!p.isMain || p.updatedAt || (p.avatar && p.avatar !== "avatar_1") || p.pin)
    );
    const refMap = (await storeGet(KEY_REFERRALS, {})) || {};
    const refRec = refMap[email] || { signups: [], upgrades: [] };
    const usersAll = (await storeGet(KEY_USERS, {})) || {};
    const refSignupCount = Math.max(
      Array.isArray(refRec.signups) ? refRec.signups.length : 0,
      Number(usersAll[email]?.referralCount || 0)
    );
    const refUpgradeCount = Array.isArray(refRec.upgrades) ? refRec.upgrades.length : 0;
    const dailyMap = (await storeGet(KEY_DAILY, {})) || {};
    const currentStreak = Number(dailyMap[email]?.streak || 0);

    const enriched = missions.filter(m => m.active).map(m => {
      const rec        = userMap[m.id] || {};
      const wCool      = wallet.missionCooldowns?.[m.id] || {};
      const lastClaimedAt = Math.max(
        Number(rec.lastClaimedAt || 0),
        Number(wCool.lastClaimedAt || 0),
        m.id === "daily_login" ? Number(wallet.dailyLoginLastClaimAt || 0) : 0
      );
      const in24hCooldown = m.limitPerDay > 0 && lastClaimedAt > 0 && (now - lastClaimedAt) < COOLDOWN_24H_MS;
      const totalCount = Math.max(Number(rec.totalCount || 0), Number(wCool.totalCount || 0));
      const dailyDone  = Boolean(in24hCooldown);
      const totalDone  = m.limitTotal > 0 && totalCount >= m.limitTotal;
      const unlockAt   = dailyDone ? (lastClaimedAt + COOLDOWN_24H_MS) : (adState.adUnlockAt && m.id.startsWith("watch_ad_") ? adState.adUnlockAt : 0);
      const cooldownRemainingMs = unlockAt > 0 ? Math.max(0, unlockAt - now) : 0;
      let targetAds = 0;
      let progress = 0;
      let target = 1;
      let eligible = false;
      if (m.id === "daily_login") {
        progress = 1; target = 1; eligible = !dailyDone;
      } else if (m.id === "watch_ad_1" || m.id === "watch_ad_3" || m.id === "watch_ad_5") {
        targetAds = m.id === "watch_ad_5" ? 5 : (m.id === "watch_ad_3" ? 3 : 1);
        const adStartedAt = Math.max(Number(rec.adProgressStartedAt || 0), Number(wCool.adProgressStartedAt || 0));
        const rawProg = Math.max(Number(rec.adProgress || 0), Number(wCool.adProgress || 0));
        const progressValid = adStartedAt > 0
          ? (now - adStartedAt) < COOLDOWN_24H_MS
          : (rec.adProgressDate === today);
        const missionAdsToday = dailyDone ? targetAds : (progressValid ? rawProg : 0);
        progress = Math.min(targetAds, missionAdsToday);
        target = targetAds;
        eligible = !dailyDone && missionAdsToday >= targetAds;
      } else if (m.id === "join_whatsapp" || m.id === "follow_facebook" || m.id === "follow_tiktok") {
        const plat = m.id === "join_whatsapp" ? "whatsapp" : (m.id === "follow_facebook" ? "facebook" : "tiktok");
        const visitedPlat = Boolean(socialVisits[plat]);
        progress = visitedPlat ? 1 : 0;
        target = 1;
        eligible = visitedPlat;
      } else if (m.id === "complete_profile") {
        progress = profileCompleted ? 1 : 0;
        target = 1;
        eligible = profileCompleted;
      } else if (m.id === "referral_invite") {
        progress = Math.min(1, refSignupCount);
        target = 1;
        eligible = refSignupCount >= 1;
      } else if (m.id === "referral_active") {
        progress = Math.min(1, refUpgradeCount);
        target = 1;
        eligible = refUpgradeCount >= 1;
      } else if (m.id === "streak_7") {
        progress = Math.min(7, currentStreak);
        target = 7;
        eligible = currentStreak >= 7;
      }
      return {
        ...m,
        description: m.desc,
        reward: m.coins,
        claimedToday: dailyDone,
        claimedTotal: totalDone,
        totalCount,
        targetAds,
        progress,
        target,
        eligible: !dailyDone && !totalDone && eligible,
        adsWatchedToday: m.id.startsWith("watch_ad_") ? progress : dailyAdsWatched,
        lastClaimedAt: lastClaimedAt || null,
        unlockAt: unlockAt || null,
        cooldownRemainingMs,
        limitPerDay: m.limitPerDay || 0,
        limitTotal: m.limitTotal || 0
      };
    });

    return Response.json(
      {
        missions: enriched,
        dailyAdsWatched,
        maxRewardedAdsPerDay,
        adUnlockAt: adState.adUnlockAt || null,
        socialVisits,
        allSocialDone
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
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
    const merged = { ...DEFAULT_CONFIG, ...cfg };
    return Response.json({ ...merged, config: merged }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "watchparty_state") {
    const room = String(url.searchParams.get("room") || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
    if (!room) return Response.json({ error: "Code room requis." }, { status: 400, headers: cors });
    const rooms = (await storeGet(KEY_WATCHPARTIES, {})) || {};
    const rec = rooms[room];
    if (!rec) return Response.json({ ok: false, error: "Salon Watch-Party introuvable ou expiré." }, { status: 404, headers: cors });
    const serverNow = Date.now();
    const anchor = computeAuthoritativeAnchor(rec, serverNow);
    const furthest = computeFurthestPlayback(rec, serverNow);
    return Response.json({ ok: true, serverNow, room: rec, anchor, furthest }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  const session = getSession(request);
  if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });
  const email = String(session.email).toLowerCase();
  const origin = getOrigin(request);

  if (action === "referral_stats" || sub === "referral") {
    const refData = await getReferralStatsForUser(email, origin);
    return Response.json({ ok: true, ...refData }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "share_status" || sub === "sharing") {
    const shareData = await getShareStatusForUser(email, origin);
    return Response.json({ ok: true, ...shareData }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ambassador_payout_status") {
    const summary = await getAmbassadorPayoutSummary(email);
    return Response.json({ ok: true, summary }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "bet_tickets") {
    const ticketsMap = (await storeGet(KEY_BET_TICKETS, {})) || {};
    const tickets = Array.isArray(ticketsMap[email]) ? ticketsMap[email] : [];
    return Response.json({ ok: true, tickets }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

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
    const maxRewardedAdsPerDay = Math.max(20, Number(cfg.maxRewardedAdsPerDay) || 20);
    const adState = normalizeWalletDailyAds(wallet, maxRewardedAdsPerDay, Date.now());
    const dailyAdsWatched = adState.dailyAdsWatched;
    return Response.json(
      {
        wallet: {
          ...wallet,
          dailyAdsWatched,
          maxRewardedAdsPerDay,
          adUnlockAt: adState.adUnlockAt || null,
          dailyLoginLastClaimAt: wallet.dailyLoginLastClaimAt || null
        },
        dailyAdsWatched,
        maxRewardedAdsPerDay,
        adUnlockAt: adState.adUnlockAt || null,
        cooldownRemainingMs: adState.cooldownRemainingMs,
        transactions: txns,
        conversionRates: cfg.conversionRates
      },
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
  const url    = new URL(request.url, "https://kibangoutv.online");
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

    const email  = String(session.email).toLowerCase();
    const daily  = (await storeGet(KEY_DAILY, {})) || {};
    const rec    = daily[email] || { streak: 0, lastClaim: "", lastChest: "", lastClaimAt: 0, lastChestAt: 0 };
    const walletBefore = await getWallet(email);
    const now    = Date.now();
    const today  = todayUTC();
    const yest   = yesterdayUTC();

    if (action === "claim" || !action) {
      let lastClaimAt = Math.max(Number(rec.lastClaimAt || 0), Number(walletBefore.dailyBonusLastClaimAt || 0));
      if (!lastClaimAt && rec.lastClaim === today) lastClaimAt = now;
      if (lastClaimAt > 0 && (now - lastClaimAt) < COOLDOWN_24H_MS) {
        const unlockAt = lastClaimAt + COOLDOWN_24H_MS;
        return Response.json(
          { error: "Bonus quotidien déjà réclamé. Revenez après 24h.", alreadyClaimed: true, unlockAt, cooldownRemainingMs: Math.max(0, unlockAt - now) },
          { status: 409, headers: cors }
        );
      }

      const continued  = (lastClaimAt > 0 && (now - lastClaimAt) <= 48 * 3600_000) || rec.lastClaim === yest;
      const newStreak  = continued ? (rec.streak || 1) + 1 : 1;
      const dayInCycle = ((newStreak - 1) % 7) + 1;
      const reward     = STREAK_REWARDS.find(r => r.day === dayInCycle) || STREAK_REWARDS[0];

      const txnRef = `daily_${email}_${Math.floor(now / 60000)}`;
      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (txns.some(t => t.email === email && t.type === "daily_bonus" && (now - Number(t.ts || t.date || 0)) < COOLDOWN_24H_MS)) {
        const lastT = txns.find(t => t.email === email && t.type === "daily_bonus");
        const unlockAt = Number(lastT?.ts || lastT?.date || now) + COOLDOWN_24H_MS;
        return Response.json({ error: "Déjà réclamé.", alreadyClaimed: true, unlockAt }, { status: 409, headers: cors });
      }

      const newBalance = await creditCoins(email, reward.coins, `Bonus quotidien ${reward.label}`, "daily_bonus", txnRef);
      const wSaved = await getWallet(email);
      wSaved.dailyBonusLastClaimAt = now;
      await saveWallet(email, wSaved);

      daily[email] = { ...rec, streak: newStreak, lastClaim: today, lastClaimAt: now };
      await storeSet(KEY_DAILY, daily);

      return Response.json(
        {
          ok: true,
          success: true,
          coinsEarned: reward.coins,
          newBalance,
          streak:     newStreak,
          dayInCycle,
          reward,
          unlockAt:   now + COOLDOWN_24H_MS,
          nextReward: STREAK_REWARDS.find(r => r.day === (dayInCycle % 7) + 1)
        },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    if (action === "chest") {
      let lastChestAt = Math.max(Number(rec.lastChestAt || 0), Number(walletBefore.dailyChestLastClaimAt || 0));
      if (!lastChestAt && rec.lastChest === today) lastChestAt = now;
      if (lastChestAt > 0 && (now - lastChestAt) < COOLDOWN_24H_MS) {
        const chestUnlockAt = lastChestAt + COOLDOWN_24H_MS;
        return Response.json(
          { error: "Coffre déjà ouvert. Revenez après 24h.", alreadyClaimed: true, chestUnlockAt, cooldownRemainingMs: Math.max(0, chestUnlockAt - now) },
          { status: 409, headers: cors }
        );
      }

      const txnRef = `chest_${email}_${Math.floor(now / 60000)}`;
      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (txns.some(t => t.email === email && t.type === "chest" && (now - Number(t.ts || t.date || 0)) < COOLDOWN_24H_MS)) {
        return Response.json({ error: "Coffre déjà ouvert.", alreadyClaimed: true }, { status: 409, headers: cors });
      }

      const prize = pickChestReward();
      let   newBalance = walletBefore.coins || 0;

      if (prize.type === "coins") {
        newBalance = await creditCoins(email, prize.value, `Coffre quotidien : ${prize.label}`, "chest", txnRef);
      } else if (prize.type === "minutes") {
        await creditMinutes(email, prize.value, `Coffre quotidien : ${prize.label}`, txnRef);
      }

      const wSaved = await getWallet(email);
      wSaved.dailyChestLastClaimAt = now;
      await saveWallet(email, wSaved);

      daily[email] = { ...rec, lastChest: today, lastChestAt: now };
      await storeSet(KEY_DAILY, daily);

      return Response.json(
        { ok: true, success: true, prize: { ...prize, amount: prize.value }, newBalance, chestUnlockAt: now + COOLDOWN_24H_MS },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
  }

  // 2. ROUTE /api/missions
  if (path.includes("/missions") || sub === "missions") {
    if (action === "social_visit") {
      const rl = checkRateLimit(request, "social_visit", 30, 60_000);
      if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

      const session = getSession(request);
      if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

      const email = String(session.email).toLowerCase();
      const body = await request.json().catch(() => ({}));
      const platform = String(body.platform || "").toLowerCase();
      if (!["whatsapp", "facebook", "tiktok"].includes(platform)) {
        return Response.json({ error: "Plateforme invalide." }, { status: 400, headers: cors });
      }
      const socialMap = (await storeGet(KEY_SOCIAL_VISITS, {})) || {};
      const cur = socialMap[email] || { whatsapp: false, facebook: false, tiktok: false };
      cur[platform] = true;
      socialMap[email] = cur;
      await storeSet(KEY_SOCIAL_VISITS, socialMap);
      const allSocialDone = Boolean(cur.whatsapp && cur.facebook && cur.tiktok);
      return Response.json({ ok: true, socialVisits: cur, allSocialDone }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }

    if (action === "claim" || !action) {
      const rl = checkRateLimit(request, "mission_claim", 20, 60_000);
      if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

      const session = getSession(request);
      if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

      const email = String(session.email).toLowerCase();
      const body  = await request.json().catch(() => ({}));
      const rawMissionId = body.missionId;

      if (!rawMissionId) return Response.json({ error: "missionId requis." }, { status: 400, headers: cors });

      const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
      const missionId = rawMissionId === "watch_ad" && !missions.some(m => m.id === "watch_ad") ? "watch_ad_1" : rawMissionId;
      const mission  = missions.find(m => m.id === missionId);
      if (!mission || !mission.active) return Response.json({ error: "Mission introuvable ou inactive." }, { status: 404, headers: cors });

      const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
      if (!userMissions[email]) userMissions[email] = {};
      const rec    = userMissions[email][missionId] || {};
      const wallet = await getWallet(email);
      const wCool  = wallet.missionCooldowns?.[missionId] || {};
      const now    = Date.now();
      const today  = todayUTC();

      const totalCount = Math.max(Number(rec.totalCount || 0), Number(wCool.totalCount || 0));
      if (mission.limitTotal > 0 && totalCount >= mission.limitTotal) {
        return Response.json({ error: "Mission déjà complétée.", alreadyClaimed: true }, { status: 409, headers: cors });
      }
      const lastClaimedAt = Math.max(
        Number(rec.lastClaimedAt || 0),
        Number(wCool.lastClaimedAt || 0),
        missionId === "daily_login" ? Number(wallet.dailyLoginLastClaimAt || 0) : 0
      );
      if (mission.limitPerDay > 0 && lastClaimedAt > 0 && (now - lastClaimedAt) < COOLDOWN_24H_MS) {
        const unlockAt = lastClaimedAt + COOLDOWN_24H_MS;
        return Response.json(
          { error: "Mission déjà complétée. Disponible dans 24h.", alreadyClaimed: true, unlockAt, cooldownRemainingMs: Math.max(0, unlockAt - now) },
          { status: 409, headers: cors }
        );
      }

      if (missionId === "watch_ad_1" || missionId === "watch_ad_3" || missionId === "watch_ad_5") {
        const adStartedAt = Math.max(Number(rec.adProgressStartedAt || 0), Number(wCool.adProgressStartedAt || 0));
        const rawProg = Math.max(Number(rec.adProgress || 0), Number(wCool.adProgress || 0));
        const progressValid = adStartedAt > 0 ? (now - adStartedAt) < COOLDOWN_24H_MS : (rec.adProgressDate === today);
        const watchedForMission = progressValid ? rawProg : 0;
        const needed = missionId === "watch_ad_5" ? 5 : (missionId === "watch_ad_3" ? 3 : 1);
        if (watchedForMission < needed) {
          return Response.json({ error: `Regardez d'abord ${needed} publicité(s) dans cette mission (${watchedForMission}/${needed}).` }, { status: 400, headers: cors });
        }
      }

      if (missionId === "join_whatsapp" || missionId === "follow_facebook" || missionId === "follow_tiktok") {
        const plat = missionId === "join_whatsapp" ? "whatsapp" : (missionId === "follow_facebook" ? "facebook" : "tiktok");
        const socialMap = (await storeGet(KEY_SOCIAL_VISITS, {})) || {};
        const sv = socialMap[email] || {};
        if (!sv[plat]) {
          return Response.json(
            { error: "Visitez d'abord la page associée via le bouton Suivre pour débloquer cette mission." },
            { status: 400, headers: cors }
          );
        }
      }

      if (missionId === "complete_profile") {
        const profilesList = (await storeGet(`kibangou_profiles_${email}`, [])) || [];
        const profileCompleted = Array.isArray(profilesList) && profilesList.some(
          (p) => p && (!p.isMain || p.updatedAt || (p.avatar && p.avatar !== "avatar_1") || p.pin)
        );
        if (!profileCompleted) {
          return Response.json(
            { error: "Personnalisez d'abord votre profil (avatar, PIN ou second profil) dans Profil & Famille." },
            { status: 400, headers: cors }
          );
        }
      }

      if (missionId === "referral_invite" || missionId === "referral_active") {
        const refMap = (await storeGet(KEY_REFERRALS, {})) || {};
        const refRec = refMap[email] || { signups: [], upgrades: [] };
        const usersAll = (await storeGet(KEY_USERS, {})) || {};
        const totalRefs = Math.max(Array.isArray(refRec.signups) ? refRec.signups.length : 0, Number(usersAll[email]?.referralCount || 0));
        if (missionId === "referral_invite" && totalRefs < 1) {
          return Response.json(
            { error: "Invitez d'abord au moins 1 ami avec votre lien de parrainage." },
            { status: 400, headers: cors }
          );
        }
        if (missionId === "referral_active" && !(Array.isArray(refRec.upgrades) && refRec.upgrades.length >= 1)) {
          return Response.json(
            { error: "Un de vos filleuls doit d'abord activer une formule Pro." },
            { status: 400, headers: cors }
          );
        }
      }

      if (missionId === "streak_7") {
        const dailyMap = (await storeGet(KEY_DAILY, {})) || {};
        const streakCount = Number(dailyMap[email]?.streak || 0);
        if (streakCount < 7) {
          return Response.json(
            { error: `Connectez-vous 7 jours de suite (${streakCount}/7).` },
            { status: 400, headers: cors }
          );
        }
      }

      const txns   = (await storeGet(KEY_TXNS, [])) || [];
      if (mission.limitPerDay > 0 && txns.some(t => t.email === email && t.type === "mission" && (t.missionId === missionId || t.ref?.startsWith(`mission_${missionId}_${email}_`)) && (now - Number(t.ts || t.date || 0)) < COOLDOWN_24H_MS)) {
        const prevTxn = txns.find(t => t.email === email && t.type === "mission" && (t.missionId === missionId || t.ref?.startsWith(`mission_${missionId}_${email}_`)));
        const unlockAt = Number(prevTxn?.ts || prevTxn?.date || now) + COOLDOWN_24H_MS;
        return Response.json({ error: "Récompense déjà créditée.", alreadyClaimed: true, unlockAt }, { status: 409, headers: cors });
      }
      const txnRef = `mission_${missionId}_${email}_${Math.floor(now / 1000)}`;

      const newBalance = await creditCoins(email, mission.coins, `Mission : ${mission.name}`, "mission", txnRef);
      const wSaved = await getWallet(email);
      wSaved.missionCooldowns = wSaved.missionCooldowns || {};
      wSaved.missionCooldowns[missionId] = {
        lastClaimedAt: now,
        totalCount: totalCount + 1,
        adProgress: 0,
        adProgressStartedAt: 0
      };
      if (missionId === "daily_login") {
        wSaved.dailyLoginLastClaimAt = now;
      }
      await saveWallet(email, wSaved);

      userMissions[email][missionId] = {
        lastDate:      today,
        dailyCount:    1,
        totalCount:    totalCount + 1,
        lastClaimedAt: now,
        adProgress:    0,
        adProgressStartedAt: 0
      };
      await storeSet(KEY_USER_MISSIONS, userMissions);

      return Response.json(
        {
          ok: true,
          success: true,
          coinsEarned: mission.coins,
          coinsAwarded: mission.coins,
          newBalance,
          mission: mission.name,
          unlockAt: mission.limitPerDay > 0 ? (now + COOLDOWN_24H_MS) : null
        },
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
    const maxAdsPerDay = Math.max(20, Number(cfg.maxRewardedAdsPerDay) || 20);
    const wallet     = await getWallet(email);
    const now        = Date.now();
    const adState    = normalizeWalletDailyAds(wallet, maxAdsPerDay, now);
    const dailyCount = adState.dailyAdsWatched;

    const body      = await request.json().catch(() => ({}));
    const adType    = String(body.adType || "rewarded").slice(0, 32);
    const missionIdRaw = String(body.missionId || "").trim();
    const missionId = (missionIdRaw === "watch_ad_1" || missionIdRaw === "watch_ad_3" || missionIdRaw === "watch_ad_5") ? missionIdRaw : "";
    if (!missionId && dailyCount >= maxAdsPerDay) {
      return Response.json(
        {
          error: `Limite atteinte (${dailyCount}/${maxAdsPerDay}). Revenez après 24h pour débloquer.`,
          limitReached: true,
          dailyAdsWatched: dailyCount,
          maxRewardedAdsPerDay: maxAdsPerDay,
          adUnlockAt: adState.adUnlockAt,
          cooldownRemainingMs: adState.cooldownRemainingMs
        },
        { status: 429, headers: cors }
      );
    }
    const sessionId = `ads_${crypto.randomBytes(12).toString("hex")}`;
    const nonce     = crypto.randomBytes(8).toString("hex");

    const sessions  = await storeGet(KEY_SESSIONS, {});
    sessions[sessionId] = {
      email, adType, missionId, nonce,
      startedAt: now,
      expiresAt: now + (AD_SESSION_TTL + AD_SESSION_GRACE) * 1000,
      verified:  false
    };
    await storeSet(KEY_SESSIONS, sessions);

    return Response.json(
      {
        sessionId, nonce,
        coinsReward:    cfg.coinsPerRewardedAd,
        expiresIn:      AD_SESSION_TTL,
        dailyAdsWatched: dailyCount,
        maxRewardedAdsPerDay: maxAdsPerDay,
        dailyRemaining: maxAdsPerDay - dailyCount,
        adUnlockAt: adState.adUnlockAt || null
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ad_unlock_minutes") {
    const rl = checkRateLimit(request, "ad_unlock_minutes", 25, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const cfg = { ...DEFAULT_CONFIG, ...(await storeGet(KEY_MON_CFG, {})) };
    const maxAdsPerDay = Math.max(20, Number(cfg.maxRewardedAdsPerDay) || 20);
    const wallet = await getWallet(email);
    const now = Date.now();
    const today = todayUTC();
    const adState = normalizeWalletDailyAds(wallet, maxAdsPerDay, now);
    const prevCount = adState.dailyAdsWatched;

    if (prevCount >= maxAdsPerDay) {
      return Response.json(
        {
          error: `Limite de ${maxAdsPerDay} publicités atteinte. Revenez après 24h.`,
          limitReached: true,
          dailyAdsWatched: prevCount,
          maxRewardedAdsPerDay: maxAdsPerDay,
          adUnlockAt: adState.adUnlockAt,
          cooldownRemainingMs: adState.cooldownRemainingMs
        },
        { status: 429, headers: cors }
      );
    }

    const minutesAdded = Math.max(5, Math.min(30, Number(cfg.adUnlockMinutes) || 10));
    wallet.dailyAdsDate = today;
    wallet.dailyAdsWindowStartedAt = adState.dailyAdsWindowStartedAt || now;
    wallet.dailyAdsWatched = prevCount + 1;
    wallet.dailyAdsLimitReachedAt = wallet.dailyAdsWatched >= maxAdsPerDay ? now : 0;
    wallet.viewingMinutes = (wallet.viewingMinutes || 0) + minutesAdded;
    await saveWallet(email, wallet);

    const users = (await storeGet(KEY_USERS, {})) || {};
    let newAdFreeUntil = now + minutesAdded * 60000;
    if (users[email]) {
      newAdFreeUntil = Math.max(now, users[email].adFreeUntil || 0) + minutesAdded * 60000;
      users[email].adFreeUntil = newAdFreeUntil;
      await storeSet(KEY_USERS, users);
    }

    await appendTxn({
      id: `adunlock_${now}_${crypto.randomBytes(4).toString("hex")}`,
      email, type: "minutes_bonus", coins: 0, minutes: minutesAdded,
      note: `Pub lecteur : +${minutesAdded} min de visionnage`,
      description: `Pub lecteur (+${minutesAdded} min)`,
      ts: now, date: now
    });

    const adUnlockAt = wallet.dailyAdsLimitReachedAt ? (wallet.dailyAdsLimitReachedAt + COOLDOWN_24H_MS) : 0;
    return Response.json(
      {
        ok: true,
        minutesAdded,
        newAdFreeUntil,
        dailyAdsWatched: wallet.dailyAdsWatched,
        maxRewardedAdsPerDay: maxAdsPerDay,
        adUnlockAt: adUnlockAt || null,
        newBalance: wallet.coins
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ad_session_verify") {
    const rl = checkRateLimit(request, "ad_verify", 25, 60_000);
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
    const maxAdsPerDay = Math.max(20, Number(cfg.maxRewardedAdsPerDay) || 20);
    const dur = Number(durationSec) || 0;
    const minRequired = 4;
    if (dur < minRequired) {
      return Response.json({ error: `Durée insuffisante (${minRequired}s min).` }, { status: 400, headers: cors });
    }

    sessions[sessionId].verified   = true;
    sessions[sessionId].verifiedAt = Date.now();
    await storeSet(KEY_SESSIONS, sessions);

    const wallet    = await getWallet(email);
    const now       = Date.now();
    const today     = todayUTC();
    const adState   = normalizeWalletDailyAds(wallet, maxAdsPerDay, now);
    const prevCount = adState.dailyAdsWatched;

    if (!adSess.missionId && prevCount >= maxAdsPerDay) {
      return Response.json(
        {
          error: "Limite quotidienne atteinte. Revenez après 24h.",
          limitReached: true,
          adUnlockAt: adState.adUnlockAt,
          cooldownRemainingMs: adState.cooldownRemainingMs
        },
        { status: 429, headers: cors }
      );
    }

    const reward = cfg.coinsPerRewardedAd;
    wallet.coins  = (wallet.coins || 0) + reward;
    wallet.earned = (wallet.earned || 0) + reward;

    let missionProgress = null;
    if (adSess.missionId) {
      const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
      if (!userMissions[email]) userMissions[email] = {};
      const mRec = userMissions[email][adSess.missionId] || {};
      wallet.missionCooldowns = wallet.missionCooldowns || {};
      const wCool = wallet.missionCooldowns[adSess.missionId] || {};
      const adStartedAt = Math.max(Number(mRec.adProgressStartedAt || 0), Number(wCool.adProgressStartedAt || 0));
      const rawPrev = Math.max(Number(mRec.adProgress || 0), Number(wCool.adProgress || 0));
      const prevM = (adStartedAt > 0 ? (now - adStartedAt) < COOLDOWN_24H_MS : (mRec.adProgressDate === today)) ? rawPrev : 0;
      missionProgress = prevM + 1;
      const newStartedAt = prevM > 0 && adStartedAt > 0 ? adStartedAt : now;
      wallet.missionCooldowns[adSess.missionId] = {
        ...wCool,
        adProgress: missionProgress,
        adProgressStartedAt: newStartedAt
      };
      userMissions[email][adSess.missionId] = {
        ...mRec,
        adProgressDate: today,
        adProgress: missionProgress,
        adProgressStartedAt: newStartedAt
      };
      await storeSet(KEY_USER_MISSIONS, userMissions);
    } else {
      wallet.dailyAdsDate    = today;
      wallet.dailyAdsWindowStartedAt = adState.dailyAdsWindowStartedAt || now;
      wallet.dailyAdsWatched = prevCount + 1;
      wallet.dailyAdsLimitReachedAt = wallet.dailyAdsWatched >= maxAdsPerDay ? now : 0;
    }
    await saveWallet(email, wallet);

    await appendTxn({
      id: `rwd_${sessionId}`, email, type: "rewarded_ad", coins: +reward, amount: +reward,
      note: adSess.missionId ? `Pub mission (${adSess.missionId})` : `Pub récompensée (${adSess.adType || "rewarded"})`,
      description: adSess.missionId ? `Pub mission (${adSess.missionId})` : "Pub récompensée",
      ts: now, date: now
    });

    const curAdState = normalizeWalletDailyAds(wallet, maxAdsPerDay, now);
    return Response.json(
      {
        ok: true,
        success: true,
        missionId:       adSess.missionId || null,
        missionProgress,
        coinsEarned:     reward,
        coinsAwarded:    reward,
        newBalance:      wallet.coins,
        dailyAdsWatched: curAdState.dailyAdsWatched,
        maxRewardedAdsPerDay: maxAdsPerDay,
        dailyRemaining:  Math.max(0, maxAdsPerDay - curAdState.dailyAdsWatched),
        adUnlockAt:      curAdState.adUnlockAt || null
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
    const cleanSelections = Array.isArray(selections)
      ? selections.slice(0, 20).map((s) => ({
          matchId: String(s?.matchId || ""),
          home: String(s?.home || "").slice(0, 60),
          away: String(s?.away || "").slice(0, 60),
          league: String(s?.league || "Football").slice(0, 60),
          pick: String(s?.pick || "home"),
          pickLabel: String(s?.pickLabel || "").slice(0, 80),
          odds: Number(s?.odds) || 1.85
        }))
      : [];
    const selCount = cleanSelections.length || 1;
    const totalOddsNum = Number(totalOdds) || cleanSelections.reduce((a, c) => a * (c.odds || 1), 1) || 1;
    const potentialGain = Math.round(stakeCoins * totalOddsNum);
    const note = `Pari sportif #${tId.slice(-6)} (${selCount} match${selCount > 1 ? 's' : ''} • Cote ${totalOddsNum.toFixed(2)})`;

    const ticketsMap = (await storeGet(KEY_BET_TICKETS, {})) || {};
    const userTickets = Array.isArray(ticketsMap[email]) ? ticketsMap[email] : [];
    const newTicket = {
      id: tId,
      date: Date.now(),
      stake: stakeCoins,
      totalOdds: totalOddsNum.toFixed(2),
      potentialGain,
      selections: cleanSelections,
      status: "pending"
    };
    userTickets.unshift(newTicket);
    ticketsMap[email] = userTickets.slice(0, 80);
    await storeSet(KEY_BET_TICKETS, ticketsMap);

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
      ticketId: tId,
      ticket: newTicket
    }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ambassador_withdraw") {
    const rl = checkRateLimit(request, "ambassador_withdraw", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });
    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });
    const email = String(session.email).toLowerCase();
    const body = await request.json().catch(() => ({}));
    const res = await requestAmbassadorPayout(email, body);
    if (!res.ok) return Response.json({ error: res.error }, { status: res.status || 400, headers: cors });
    return Response.json(res, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "watchparty_create" || action === "watchparty_sync" || action === "watchparty_chat") {
    const rl = checkRateLimit(request, "watchparty", 60, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });
    const body = await request.json().catch(() => ({}));
    const session = getSession(request);
    const now = Date.now();
    const rooms = (await storeGet(KEY_WATCHPARTIES, {})) || {};
    // Purge expired rooms (> 6h)
    for (const [k, v] of Object.entries(rooms)) {
      if (!v || now - Number(v.updatedAt || v.createdAt || 0) > 6 * 3600 * 1000) delete rooms[k];
    }

    if (action === "watchparty_create") {
      const code = String(body.room || `KIB-${crypto.randomBytes(2).toString("hex").toUpperCase()}`)
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "")
        .slice(0, 24);
      const hostName = String(body.userName || session?.name || "Hôte").slice(0, 32);
      const actorKey = String(body.clientId || session?.email || hostName).toLowerCase().slice(0, 64);
      const media = sanitizeWatchPartyMedia(body.media, null);
      const startTime = Math.max(0, Number(body.currentTime || 0));
      const startRate = Number(body.rate || 1) || 1;
      const roomRec = {
        code,
        hostName,
        hostClientId: actorKey,
        hostEmail: session?.email ? String(session.email).toLowerCase() : "",
        media,
        participants: {
          [actorKey]: {
            userName: hostName,
            currentTime: startTime,
            paused: Boolean(body.paused),
            rate: startRate,
            updatedAt: now
          }
        },
        anchor: {
          seq: 1,
          paused: Boolean(body.paused),
          basePosition: startTime,
          rate: startRate,
          anchorServerMs: now,
          updatedBy: hostName
        },
        playback: {
          paused: Boolean(body.paused),
          currentTime: startTime,
          rate: startRate,
          updatedAt: now,
          updatedBy: hostName
        },
        messages: [
          {
            id: `msg_${now}`,
            userName: "KibangouTV",
            system: true,
            text: `Salon ${code} ouvert par ${hostName} — partagez le lien pour regarder ensemble !`,
            ts: now
          }
        ],
        createdAt: now,
        updatedAt: now
      };
      rooms[code] = roomRec;
      await storeSet(KEY_WATCHPARTIES, rooms);
      return Response.json({
        ok: true,
        serverNow: now,
        room: roomRec,
        anchor: computeAuthoritativeAnchor(roomRec, now),
        furthest: computeFurthestPlayback(roomRec, now)
      }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }

    const code = String(body.room || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 24);
    const roomRec = code ? rooms[code] : null;
    if (!roomRec) {
      return Response.json({ ok: false, error: "Salon Watch-Party introuvable ou expiré." }, { status: 404, headers: cors });
    }

    if (action === "watchparty_sync") {
      const actor = String(body.userName || session?.name || "Membre").slice(0, 32);
      const actorKey = String(body.clientId || session?.email || actor).toLowerCase().slice(0, 64);
      if (!roomRec.hostClientId) roomRec.hostClientId = actorKey;
      const isHostActor = actorKey === String(roomRec.hostClientId || "").toLowerCase();
      const forceAuthoritative = Boolean(isHostActor || body.takeControl === true);

      if (body.takeControl === true) {
        roomRec.hostClientId = actorKey;
        roomRec.hostName = actor;
      }

      if (forceAuthoritative && body.media && typeof body.media === "object" && (body.media.itemId || body.media.channelName || body.media.title)) {
        roomRec.media = sanitizeWatchPartyMedia(body.media, roomRec.media);
      } else if (!roomRec.media && body.media && typeof body.media === "object") {
        roomRec.media = sanitizeWatchPartyMedia(body.media, null);
      }

      if (!roomRec.participants || typeof roomRec.participants !== "object") {
        roomRec.participants = {};
      }
      const posSec = Math.max(0, Number(body.currentTime || 0));
      const rateVal = Number(body.rate || 1) || 1;
      const pausedVal = Boolean(body.paused);
      roomRec.participants[actorKey] = {
        userName: actor,
        currentTime: posSec,
        paused: pausedVal,
        rate: rateVal,
        updatedAt: now
      };

      if (forceAuthoritative) {
        const prevSeq = Number(roomRec.anchor?.seq || 0);
        const eventKind = String(body.event || "");
        const prevPaused = Boolean(roomRec.anchor?.paused);
        const prevPos = Number(roomRec.anchor?.basePosition ?? 0);
        const isExplicitCommand = eventKind === "play" || eventKind === "pause" || eventKind === "seek" || eventKind === "media" || eventKind === "rate" || body.takeControl === true || pausedVal !== prevPaused || Math.abs(posSec - prevPos) > 2.5;
        roomRec.anchor = {
          seq: isExplicitCommand ? prevSeq + 1 : Math.max(1, prevSeq),
          paused: pausedVal,
          basePosition: posSec,
          rate: rateVal,
          anchorServerMs: now,
          updatedBy: actor,
          event: eventKind || "heartbeat"
        };
      }

      const anchor = computeAuthoritativeAnchor(roomRec, now);
      const furthest = computeFurthestPlayback(roomRec, now);
      if (anchor) {
        roomRec.playback = {
          paused: anchor.paused,
          currentTime: anchor.projectedTime,
          rate: anchor.rate,
          updatedAt: now,
          updatedBy: anchor.hostName
        };
      }
      roomRec.updatedAt = now;
      rooms[code] = roomRec;
      await storeSet(KEY_WATCHPARTIES, rooms);
      return Response.json({ ok: true, serverNow: now, room: roomRec, anchor, furthest }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }

    if (action === "watchparty_chat") {
      const userName = String(body.userName || session?.name || "Invité").trim().slice(0, 32) || "Invité";
      const avatar = String(body.avatar || "").slice(0, 32);
      const sticker = String(body.sticker || "").trim().replace(/[^a-z0-9_-]/gi, "").slice(0, 32);
      const text = String(body.text || "").trim().slice(0, 280);
      if (!text && !sticker) return Response.json({ ok: false, error: "Message vide." }, { status: 400, headers: cors });
      if (!Array.isArray(roomRec.messages)) roomRec.messages = [];
      const msg = {
        id: `m_${now}_${crypto.randomBytes(2).toString("hex")}`,
        userName,
        avatar,
        sticker: sticker || undefined,
        text,
        ts: now
      };
      roomRec.messages.push(msg);
      roomRec.messages = roomRec.messages.slice(-60);
      roomRec.updatedAt = now;
      rooms[code] = roomRec;
      await storeSet(KEY_WATCHPARTIES, rooms);
      return Response.json({ ok: true, message: msg, messages: roomRec.messages }, { headers: { ...cors, "Cache-Control": "no-store" } });
    }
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

    const users = (await storeGet(KEY_USERS, {})) || {};
    let newAdFreeUntil = Date.now() + rate.minutes * 60000;
    if (users[email]) {
      newAdFreeUntil = Math.max(Date.now(), users[email].adFreeUntil || 0) + rate.minutes * 60000;
      users[email].adFreeUntil = newAdFreeUntil;
      await storeSet(KEY_USERS, users);
    }

    await appendTxn({
      id: `rdm_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
      email, type: "redeem", coins: -coins, note: `Conversion ${coins} coins → ${rate.minutes} min`, ts: Date.now()
    });

    return Response.json(
      {
        ok: true,
        success: true,
        coinsSpent:        coins,
        minutesAdded:      rate.minutes,
        newBalance:        wallet.coins,
        newViewingMinutes: wallet.viewingMinutes,
        newAdFreeUntil
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "share_create") {
    const rl = checkRateLimit(request, "share_create", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const res = await createShareSlotForUser(email, getOrigin(request));
    if (!res.ok) return Response.json({ error: res.error }, { status: res.status || 400, headers: cors });
    return Response.json(
      {
        ok: true,
        slot: res.slot,
        maxSlots: res.maxSlots,
        usedSlots: res.usedSlots,
        availableSlots: res.availableSlots
      },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "share_redeem") {
    const rl = checkRateLimit(request, "share_redeem", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body = await request.json().catch(() => ({}));
    const rawToken = body.token || body.code || url.searchParams.get("token") || "";
    const res = await redeemShareTokenForUser(email, rawToken);
    if (!res.ok) return Response.json({ error: res.error }, { status: res.status || 400, headers: cors });
    return Response.json(
      { ok: true, sharedAccess: res.sharedAccess },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "share_revoke") {
    const rl = checkRateLimit(request, "share_revoke", 15, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body = await request.json().catch(() => ({}));
    const slotId = body.slotId || body.id || "";
    const res = await revokeShareSlotForUser(email, slotId);
    if (!res.ok) return Response.json({ error: res.error }, { status: res.status || 400, headers: cors });
    return Response.json(res, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "referral_apply") {
    const rl = checkRateLimit(request, "referral_apply", 10, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });
    const email = String(session.email).toLowerCase();
    const body = await request.json().catch(() => ({}));
    const rawCode = String(body.code || body.ref || "").trim().toUpperCase();
    if (!rawCode) return Response.json({ error: "Code parrain requis." }, { status: 400, headers: cors });

    const users = (await storeGet(KEY_USERS, {})) || {};
    const meRec = users[email];
    if (!meRec) return Response.json({ error: "Compte introuvable." }, { status: 404, headers: cors });
    if (meRec.referredBy) {
      return Response.json({ error: "Un code parrain est déjà lié à votre compte." }, { status: 409, headers: cors });
    }

    const sponsor = Object.values(users).find(
      (u) => u && String(u.referralCode || makeReferralCodeForEmail(u.email)).toUpperCase() === rawCode
    );
    if (!sponsor || String(sponsor.email || "").toLowerCase() === email) {
      return Response.json({ error: "Code parrain invalide ou personnel." }, { status: 400, headers: cors });
    }

    const sponsorEmail = String(sponsor.email).toLowerCase();
    sponsor.referralCode = sponsor.referralCode || makeReferralCodeForEmail(sponsorEmail);
    sponsor.referralCount = (sponsor.referralCount || 0) + 1;
    sponsor.adFreeUntil = Math.max(Date.now(), sponsor.adFreeUntil || 0) + 86400000;
    meRec.referredBy = sponsorEmail;
    users[sponsorEmail] = sponsor;
    users[email] = meRec;
    await storeSet(KEY_USERS, users);

    await recordReferralSignup({
      sponsorEmail,
      newEmail: email,
      newName: meRec.name || email.split("@")[0]
    });
    const newBalance = await creditWalletCoinsIdempotent(
      email,
      25,
      `Bonus code parrain (${sponsor.referralCode})`,
      "referral_welcome",
      `ref_welcome_${email}`
    );

    return Response.json(
      { ok: true, sponsorCode: sponsor.referralCode, coinsBonus: 25, newBalance },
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
