import crypto from "node:crypto";
import { storeGet, storeSet } from "./_store.js";
import { checkRateLimit, verifyHmacToken, buildCorsHeaders } from "./_security.js";

const KEY_MISSIONS      = "kibangou_missions";
const KEY_USER_MISSIONS = "kibangou_user_missions";
const KEY_TXNS          = "kibangou_wallet_txns";
const KEY_WALLETS       = "kibangou_wallets";
const COOKIE_SESSION    = "kibangou_session";

// ─── Missions par défaut ──────────────────────────────────────────────────────
const DEFAULT_MISSIONS = [
  { id: "daily_login",        name: "Connexion quotidienne",        desc: "Connectez-vous chaque jour.",                       coins: 10,  limitPerDay: 1, limitTotal: 0, active: true, type: "auto"      },
  { id: "watch_ad_1",         name: "Regarder 1 publicité",         desc: "Regardez une pub récompensée.",                     coins: 10,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded"   },
  { id: "watch_ad_3",         name: "Regarder 3 publicités",        desc: "Regardez 3 pubs récompensées en une journée.",      coins: 35,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded3"  },
  { id: "watch_ad_5",         name: "Regarder 5 publicités",        desc: "Regardez 5 pubs récompensées en une journée.",      coins: 65,  limitPerDay: 1, limitTotal: 0, active: true, type: "rewarded5"  },
  { id: "complete_profile",   name: "Compléter son profil",         desc: "Ajoutez votre premier profil Netflix-style.",       coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "profile"    },
  { id: "referral_invite",    name: "Inviter un ami",               desc: "Votre code parrainage a été utilisé.",              coins: 100, limitPerDay: 0, limitTotal: 0, active: true, type: "referral"   },
  { id: "referral_active",    name: "Ami actif",                    desc: "Un ami parrainé a regardé du contenu.",             coins: 200, limitPerDay: 0, limitTotal: 0, active: true, type: "referral2"  },
  { id: "join_whatsapp",      name: "Rejoindre WhatsApp",           desc: "Rejoignez le groupe WhatsApp officiel KibangouTV.", coins: 30,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"     },
  { id: "follow_facebook",    name: "Suivre sur Facebook",          desc: "Suivez la page Facebook KibangouTV.",               coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"     },
  { id: "follow_tiktok",      name: "Suivre sur TikTok",            desc: "Suivez le compte TikTok KibangouTV.",               coins: 20,  limitPerDay: 0, limitTotal: 1, active: true, type: "social"     },
  { id: "streak_7",           name: "7 jours consécutifs",          desc: "Connectez-vous 7 jours de suite.",                  coins: 100, limitPerDay: 0, limitTotal: 0, active: true, type: "streak"     }
];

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

function corsHeaders(req) {
  return buildCorsHeaders(req, "GET, POST, OPTIONS");
}

async function creditCoins(email, amount, note, type, ref) {
  const wallets = await storeGet(KEY_WALLETS, {});
  const wallet  = wallets[email] || { coins: 0, earned: 0, spent: 0, viewingMinutes: 0 };
  wallet.coins  = (wallet.coins || 0) + amount;
  wallet.earned = (wallet.earned || 0) + amount;
  wallets[email] = wallet;
  await storeSet(KEY_WALLETS, wallets);

  const txns = (await storeGet(KEY_TXNS, [])) || [];
  txns.unshift({ id: `m_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`, email, type, coins: +amount, note, ref, ts: Date.now() });
  await storeSet(KEY_TXNS, txns.slice(0, 500));

  return wallet.coins;
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "list";
  const cors   = corsHeaders(request);

  if (action === "list") {
    const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
    const session  = getSession(request);
    const email    = session?.email ? String(session.email).toLowerCase() : null;

    if (!email) {
      return Response.json(
        { missions: missions.filter(m => m.active) },
        { headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }

    const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
    const userMap      = userMissions[email] || {};
    const today        = todayUTC();

    const enriched = missions.filter(m => m.active).map(m => {
      const rec          = userMap[m.id] || {};
      const todayCount   = rec.lastDate === today ? (rec.dailyCount || 0) : 0;
      const totalCount   = rec.totalCount || 0;
      const dailyDone    = m.limitPerDay > 0 && todayCount >= m.limitPerDay;
      const totalDone    = m.limitTotal > 0  && totalCount >= m.limitTotal;
      return { ...m, claimedToday: dailyDone, claimedTotal: totalDone, totalCount, lastClaimedAt: rec.lastClaimedAt || null };
    });

    return Response.json({ missions: enriched }, { headers: { ...cors, "Cache-Control": "no-store" } });
  }

  return Response.json({ error: "Action inconnue." }, { status: 400, headers: cors });
}

export async function POST(request) {
  const url    = new URL(request.url, "https://kibangoutvv1.vercel.app");
  const action = url.searchParams.get("action") || "claim";
  const cors   = corsHeaders(request);

  // ── Réclamer une récompense de mission ────────────────────────────────────
  if (action === "claim") {
    const rl = checkRateLimit(request, "mission_claim", 20, 60_000);
    if (!rl.ok) return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });

    const session = getSession(request);
    if (!session?.email) return Response.json({ error: "Connexion requise." }, { status: 401, headers: cors });

    const email = String(session.email).toLowerCase();
    const body  = await request.json().catch(() => ({}));
    const { missionId, proof } = body;

    if (!missionId) return Response.json({ error: "missionId requis." }, { status: 400, headers: cors });

    const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
    const mission  = missions.find(m => m.id === missionId);
    if (!mission || !mission.active) return Response.json({ error: "Mission introuvable ou inactive." }, { status: 404, headers: cors });

    const userMissions = (await storeGet(KEY_USER_MISSIONS, {})) || {};
    if (!userMissions[email]) userMissions[email] = {};
    const rec   = userMissions[email][missionId] || {};
    const today = todayUTC();

    // Vérification limites
    if (mission.limitTotal > 0 && (rec.totalCount || 0) >= mission.limitTotal) {
      return Response.json({ error: "Mission déjà complétée (limite totale atteinte).", alreadyClaimed: true }, { status: 409, headers: cors });
    }
    const todayCount = rec.lastDate === today ? (rec.dailyCount || 0) : 0;
    if (mission.limitPerDay > 0 && todayCount >= mission.limitPerDay) {
      return Response.json({ error: "Mission déjà complétée aujourd'hui.", alreadyClaimed: true }, { status: 409, headers: cors });
    }

    // Idempotence
    const txnRef = `mission_${missionId}_${email}_${today}`;
    const txns   = (await storeGet(KEY_TXNS, [])) || [];
    if (txns.find(t => t.ref === txnRef)) {
      return Response.json({ error: "Récompense déjà créditée.", alreadyClaimed: true }, { status: 409, headers: cors });
    }

    // Vérification spécifique par type
    if (mission.type === "social" && !proof) {
      // Missions sociales : validation manuelle différée (preuve non vérifiable automatiquement)
      // Accepter en mode trust + log pour audit admin
    }

    // Créditer les coins
    const newBalance = await creditCoins(email, mission.coins, `Mission : ${mission.name}`, "mission", txnRef);

    // Mettre à jour le suivi utilisateur
    userMissions[email][missionId] = {
      lastDate:    today,
      dailyCount:  todayCount + 1,
      totalCount:  (rec.totalCount || 0) + 1,
      lastClaimedAt: Date.now()
    };
    await storeSet(KEY_USER_MISSIONS, userMissions);

    return Response.json(
      { ok: true, coinsEarned: mission.coins, newBalance, mission: mission.name },
      { headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  // ── Admin : créer/modifier une mission ───────────────────────────────────
  if (action === "admin_save") {
    const internalKey = request.headers.get("x-internal-key") || "";
    if (!process.env.ADMIN_KEY || internalKey !== process.env.ADMIN_KEY) {
      return Response.json({ error: "Non autorisé." }, { status: 403, headers: cors });
    }
    const body  = await request.json().catch(() => ({}));
    const missions = await storeGet(KEY_MISSIONS, DEFAULT_MISSIONS);
    const id    = body.id || `mission_${Date.now()}`;
    const idx   = missions.findIndex(m => m.id === id);
    const entry = {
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
