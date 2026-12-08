import {
  KEY_ACTIVE_PROMO,
  KEY_DYNAMIC_PLANS,
  PLAN_DURATION_PRESETS,
  PLAN_FEATURES_CATALOG,
  getActivePromoConfig,
  getDynamicPlansList,
  getDynamicPlansMap,
  recordReferralUpgrade,
  storeGet,
  storeSet
} from "./_store.js";
import { buildCorsHeaders, verifyHmacToken } from "./_security.js";
import { buildAdultLiveChannelsCatalog, getMovieboxTokenStatus, resolveMoviboxLiveChannel, saveMovieboxToken } from "./_movibox.js";
import { fetchEasyplayLiveCatalog, resolveEasyplayStream } from "./easyplay.js";

const KEY_CHANNEL_HEALTH = "kibangou_channel_health";
const KEY_DISABLED_CHANNELS = "kibangou_disabled_channels";

const USERS_FILE = "kibangou_users";
const ADS_FILE = "kibangou_ads";
const AD_NETWORK_FILE = "kibangou_ad_network";
const ADS_GLOBAL_FILE = "kibangou_ads_global";
const LEDGER_FILE = "kibangou_ledger";
const ADMIN_COOKIE = "kibangou_admin";

function verifyToken(token) {
  return verifyHmacToken(token);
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

function isAdminAuthorized(request) {
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const tok = verifyToken(cookies[ADMIN_COOKIE]);
  if (tok && tok.role === "admin") return true;
  const adminEmail = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (adminEmail) {
    const uTok = verifyToken(cookies["kibangou_session"]);
    if (uTok && String(uTok.email || "").toLowerCase() === adminEmail) return true;
  }
  return false;
}

async function readJson(key, fallback) {
  return await storeGet(key, fallback);
}

async function writeJson(key, data) {
  await storeSet(key, data);
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS") });
}

export async function GET(request) {
  const cors = buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.vercel.app");
  const action = url.searchParams.get("action") || "public_ads";

  if (action === "public_ads") {
    const globalCfg = await readJson(ADS_GLOBAL_FILE, { ads_enabled: true });
    const ads_enabled = globalCfg.ads_enabled !== false;
    if (!ads_enabled) {
      return Response.json({ ads: [], adNetwork: { enabled: false }, ads_enabled: false }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const ads = await readJson(ADS_FILE, []);
    const active = Array.isArray(ads) ? ads.filter((a) => a && a.active) : [];
    const net = await readJson(AD_NETWORK_FILE, { enabled: false, provider: "adsterra", scriptUrl: "", smartlinkUrl: "" });
    const adNetwork = net && net.enabled ? { enabled: true, provider: net.provider || "adsterra", scriptUrl: net.scriptUrl || "", smartlinkUrl: net.smartlinkUrl || "" } : { enabled: false };
    return Response.json({ ads: active, adNetwork, ads_enabled: true }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "ads_global") {
    const globalCfg = await readJson(ADS_GLOBAL_FILE, { ads_enabled: true });
    return Response.json({ ads_enabled: globalCfg.ads_enabled !== false }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "public_plans") {
    const [plans, promo] = await Promise.all([
      getDynamicPlansList(false),
      getActivePromoConfig()
    ]);
    return Response.json(
      { plans, promo, featuresCatalog: PLAN_FEATURES_CATALOG, durations: PLAN_DURATION_PRESETS },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (!isAdminAuthorized(request)) {
    return Response.json({ error: "Accès administrateur requis." }, { status: 401, headers: cors });
  }

  if (action === "plans_list") {
    const [plans, promo] = await Promise.all([
      getDynamicPlansList(true),
      getActivePromoConfig()
    ]);
    return Response.json(
      { plans, promo, featuresCatalog: PLAN_FEATURES_CATALOG },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ad_network") {
    const net = await readJson(AD_NETWORK_FILE, { enabled: false, provider: "adsterra", scriptUrl: "", smartlinkUrl: "" });
    return Response.json({ adNetwork: net }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "moviebox_token") {
    const tokenStatus = await getMovieboxTokenStatus();
    return Response.json({ tokenStatus }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health") {
    const [reportRaw, disabledRaw] = await Promise.all([
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] }),
      readJson(KEY_DISABLED_CHANNELS, {})
    ]);
    const report = reportRaw && typeof reportRaw === "object" ? reportRaw : { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] };
    const disabledMap = disabledRaw && typeof disabledRaw === "object" ? disabledRaw : {};
    const list = Array.isArray(report.channels) ? report.channels : [];
    const onlineCount = list.filter((c) => c.status === "online" && !disabledMap[c.id]).length;
    const deadCount = list.filter((c) => c.status === "dead" && !disabledMap[c.id]).length;
    return Response.json(
      { ok: true, report: { ...report, onlineCount, deadCount, channels: list }, disabledMap },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "store_health") {
    const w = await storeSet("kibangou_health_test", { ok: true, ts: Date.now() }, 60);
    const r = await storeGet("kibangou_health_test", null);
    return Response.json({ persistent: Boolean(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL), write: w, readOk: Boolean(r?.ok) }, { status: 200, headers: cors });
  }

  if (action === "users") {
    const usersObj = await readJson(USERS_FILE, {});
    const users = Object.values(usersObj).map((u) => ({
      email: u.email,
      name: u.name || u.email,
      provider: u.provider || "email",
      banned: Boolean(u.banned),
      referralCode: u.referralCode || "",
      referralCount: u.referralCount || 0,
      referredBy: u.referredBy || null,
      adFreeUntil: u.adFreeUntil || 0,
      adultVipUntil: u.adultVipUntil || 0,
      noAdsVipUntil: u.noAdsVipUntil || 0,
      createdAt: u.createdAt || null,
      lastSeen: u.lastSeen || u.createdAt || null
    }));
    users.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    return Response.json({ users }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "monetization") {
    const usersObj = await readJson(USERS_FILE, {});
    const usersList = Object.values(usersObj);
    const ads = await readJson(ADS_FILE, []);
    const ledger = await readJson(LEDGER_FILE, []);
    const now = Date.now();

    const adFcfa = ledger.filter((l) => l.type === "ad_revenue").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);
    const noAdsFcfa = ledger.filter((l) => l.type === "no_ads_vip").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);
    const adultFcfa = ledger.filter((l) => l.type === "adult_vip").reduce((s, l) => s + (Number(l.amountFcfa) || 0), 0);

    const activeAdultSubs = usersList.filter((u) => (u.adultVipUntil || 0) > now).length;
    const activeNoAdsSubs = usersList.filter((u) => (u.noAdsVipUntil || 0) > now).length;
    const totalReferrals = usersList.reduce((s, u) => s + (u.referralCount || 0), 0);
    const adImpressions = (Array.isArray(ads) ? ads : []).reduce((s, a) => s + (a.impressions || 0), 0);
    const adClicks = (Array.isArray(ads) ? ads : []).reduce((s, a) => s + (a.clicks || 0), 0);

    return Response.json(
      {
        totals: {
          totalFcfa: adFcfa + noAdsFcfa + adultFcfa,
          adFcfa,
          noAdsFcfa,
          adultFcfa,
          activeAdultSubs,
          activeNoAdsSubs,
          totalReferrals,
          adImpressions,
          adClicks
        },
        ledger: (Array.isArray(ledger) ? ledger : []).slice(0, 50)
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "ads") {
    const ads = await readJson(ADS_FILE, []);
    return Response.json({ ads: Array.isArray(ads) ? ads : [] }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health_scan") {
    const source = String(body.source || "easyplay").toLowerCase();
    const offset = Math.max(0, Number(body.offset) || 0);
    const limit = Math.max(1, Math.min(35, Number(body.limit) || 20));
    const reset = Boolean(body.reset) || offset === 0;

    const [disabledMap, existingReport] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] })
    ]);
    const dis = disabledMap && typeof disabledMap === "object" ? disabledMap : {};

    let catalogPool = [];
    if (source === "adult" || source === "all") {
      const adultList = await buildAdultLiveChannelsCatalog().catch(() => []);
      catalogPool.push(...(adultList || []).map((c) => ({ ...c, _srcKind: "adult" })));
    }
    if (source === "easyplay" || source === "all") {
      const easyList = await fetchEasyplayLiveCatalog("live").catch(() => []);
      catalogPool.push(...(easyList || []).map((c) => ({ ...c, _srcKind: "easyplay" })));
    }
    catalogPool = catalogPool.filter((c) => c && !dis[c.id]);

    const slice = catalogPool.slice(offset, offset + limit);
    const scannedResults = [];
    for (let i = 0; i < slice.length; i += 4) {
      const group = slice.slice(i, i + 4);
      const batchRes = await Promise.all(group.map(async (ch) => {
        const started = Date.now();
        try {
          if (ch._srcKind === "adult" && String(ch.url || "").startsWith("movibox-live:")) {
            const rk = String(ch.url).slice("movibox-live:".length);
            const r = await resolveMoviboxLiveChannel(rk);
            return {
              id: ch.id,
              name: ch.name,
              group: ch.group || "Chaînes TV +18",
              source: "adult",
              status: r?.url ? "online" : "dead",
              reason: r?.url ? `OK (${r.streamFormat || "video"})` : "Aucune source vidéo valide",
              latencyMs: Date.now() - started,
              checkedAt: Date.now()
            };
          }
          const r = await resolveEasyplayStream({
            xtreamId: ch.xtreamId || String(ch.id || "").replace(/^xtream:/i, ""),
            name: ch.name,
            group: ch.group,
            allowFallback: false
          });
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: "easyplay",
            status: r?.ok ? "online" : "dead",
            reason: r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || `HTTP ${r?.upstreamStatus || 503}`),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        } catch (err) {
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: ch._srcKind || "easyplay",
            status: "dead",
            reason: String(err?.message || "Erreur réseau").slice(0, 80),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        }
      }));
      scannedResults.push(...batchRes);
    }

    const prevMap = new Map(
      (!reset && Array.isArray(existingReport?.channels) ? existingReport.channels : []).map((c) => [c.id, c])
    );
    for (const r of scannedResults) {
      prevMap.set(r.id, r);
    }
    const mergedList = Array.from(prevMap.values());
    const onlineCount = mergedList.filter((c) => c.status === "online" && !dis[c.id]).length;
    const deadCount = mergedList.filter((c) => c.status === "dead" && !dis[c.id]).length;
    const nextReport = {
      scannedAt: Date.now(),
      totalAvailable: catalogPool.length,
      total: mergedList.length,
      onlineCount,
      deadCount,
      channels: mergedList
    };
    await writeJson(KEY_CHANNEL_HEALTH, nextReport);
    return Response.json({
      ok: true,
      scannedCount: slice.length,
      nextOffset: offset + slice.length,
      totalAvailable: catalogPool.length,
      done: offset + slice.length >= catalogPool.length || slice.length === 0,
      report: nextReport
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health_action") {
    const mode = String(body.mode || "").toLowerCase();
    const chId = String(body.id || "").trim();
    const [disabledRaw, reportRaw] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] })
    ]);
    const dis = disabledRaw && typeof disabledRaw === "object" ? { ...disabledRaw } : {};
    const report = reportRaw && typeof reportRaw === "object" ? { ...reportRaw } : { channels: [] };
    const list = Array.isArray(report.channels) ? report.channels : [];

    if (mode === "delete_all_dead") {
      let deletedCount = 0;
      for (const ch of list) {
        if (ch && ch.status === "dead" && !ch.kept && !dis[ch.id]) {
          dis[ch.id] = { id: ch.id, name: ch.name || "", group: ch.group || "", deletedAt: Date.now() };
          ch.decision = "deleted";
          deletedCount++;
        }
      }
      await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
      return Response.json({ ok: true, deletedCount, disabledCount: Object.keys(dis).length }, { status: 200, headers: cors });
    }

    if (!chId) return Response.json({ error: "Identifiant chaîne requis." }, { status: 400, headers: cors });
    if (mode === "delete") {
      dis[chId] = { id: chId, name: String(body.name || ""), group: String(body.group || ""), deletedAt: Date.now() };
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "deleted"; ch.kept = false; }
      }
    } else if (mode === "keep") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "kept"; ch.kept = true; }
      }
    } else if (mode === "restore") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { delete ch.decision; delete ch.kept; }
      }
    } else {
      return Response.json({ error: "Mode invalide (keep/delete/restore/delete_all_dead)." }, { status: 400, headers: cors });
    }

    await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
    return Response.json({ ok: true, id: chId, mode }, { status: 200, headers: cors });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}

export async function POST(request) {
  const cors = buildCorsHeaders(request, "GET, POST, DELETE, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.vercel.app");
  const action = url.searchParams.get("action") || "";
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Invalid payload" }, { status: 400, headers: cors });
  }

  if (action === "ad_event") {
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const ad = list.find((a) => a.id === String(body.id || ""));
    if (ad) {
      const evType = String(body.event || body.eventType || "impression").toLowerCase();
      if (evType === "click") ad.clicks = (ad.clicks || 0) + 1;
      else ad.impressions = (ad.impressions || 0) + 1;
      await writeJson(ADS_FILE, list);
    }
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (!isAdminAuthorized(request)) {
    return Response.json({ error: "Accès administrateur requis." }, { status: 401, headers: cors });
  }

  if (action === "grant_sub") {
    const email = String(body.email || "").trim().toLowerCase();
    const plan = body.plan === "pro_vip" ? "pro_vip" : (body.plan === "no_ads_vip" ? "no_ads_vip" : "adult_vip");
    const days = Math.max(1, Number(body.days) || 30);
    const amountFcfa = Math.max(0, Number(body.amountFcfa) || 0);
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) {
      users[email] = { email, name: email.split("@")[0], provider: "manual", createdAt: Date.now(), lastSeen: Date.now() };
    }
    const until = Math.max(Date.now(), users[email][plan === "adult_vip" ? "adultVipUntil" : "noAdsVipUntil"] || 0) + days * 86400000;
    if (plan === "adult_vip") {
      users[email].adultVipUntil = until;
      users[email].activePlanTier = users[email].activePlanTier || "adult_vip";
    } else {
      users[email].noAdsVipUntil = until;
      users[email].activePlanTier = plan === "pro_vip" ? "pro" : "vip";
    }
    users[email].activePlanUntil = Math.max(until, Number(users[email].activePlanUntil || 0));
    users[email].activePlanDays = days;
    users[email].planMaxScreens = plan === "no_ads_vip" ? 4 : 2;
    users[email].planFeatures = plan === "adult_vip"
      ? ["no_ads", "hd_4k", "adult_pro"]
      : (plan === "pro_vip"
        ? ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party"]
        : ["no_ads", "hd_4k", "offline_download", "multi_profile", "watch_party", "family_share"]);
    await writeJson(USERS_FILE, users);

    const now = Date.now();
    const ledger = await readJson(LEDGER_FILE, []);
    const list = Array.isArray(ledger) ? ledger : [];
    list.unshift({
      id: `tx_${now}`,
      type: plan,
      email,
      days,
      amountFcfa,
      note: plan === "adult_vip" ? `Abonnement Adulte +18 (${days}j)` : `Abonnement Sans Pubs (${days}j)`,
      ts: now
    });
    await writeJson(LEDGER_FILE, list.slice(0, 200));

    if (amountFcfa > 0) {
      await recordReferralUpgrade({
        buyerEmail: email,
        planId: plan,
        planType: plan,
        days,
        amountFcfa,
        paymentId: `adm_sub_${now}_${email}`
      });
    }
    return Response.json({ ok: true, until }, { status: 200, headers: cors });
  }

  if (action === "add_ad_revenue") {
    const amountFcfa = Math.max(0, Number(body.amountFcfa) || 0);
    const note = String(body.note || "Revenus publicitaires").slice(0, 120);
    const ledger = await readJson(LEDGER_FILE, []);
    const list = Array.isArray(ledger) ? ledger : [];
    list.unshift({
      id: `tx_${Date.now()}`,
      type: "ad_revenue",
      email: "ads-network",
      amountFcfa,
      note,
      ts: Date.now()
    });
    await writeJson(LEDGER_FILE, list.slice(0, 200));
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "user_toggle_ban") {
    const email = String(body.email || "").trim().toLowerCase();
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) return Response.json({ error: "Utilisateur introuvable." }, { status: 404, headers: cors });
    users[email].banned = Boolean(body.banned);
    await writeJson(USERS_FILE, users);
    return Response.json({ ok: true, banned: users[email].banned }, { status: 200, headers: cors });
  }

  if (action === "user_delete") {
    const email = String(body.email || "").trim().toLowerCase();
    const users = await readJson(USERS_FILE, {});
    delete users[email];
    await writeJson(USERS_FILE, users);
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "user_grant_vip") {
    const email = String(body.email || "").trim().toLowerCase();
    const plan = String(body.plan || "both").trim();
    const days = Math.max(1, Number(body.days) || 30);
    if (!email) return Response.json({ error: "E-mail requis." }, { status: 400, headers: cors });
    const users = await readJson(USERS_FILE, {});
    if (!users[email]) return Response.json({ error: "Utilisateur introuvable." }, { status: 404, headers: cors });

    const now = Date.now();
    const addMs = days * 86400000;
    if (plan === "revoke") {
      users[email].noAdsVipUntil = 0;
      users[email].adultVipUntil = 0;
      users[email].planFeatures = [];
      users[email].activePlanUntil = 0;
      users[email].activePlanName = "";
      users[email].activePlanTier = "";
      users[email].activePlanId = "";
    } else {
      let maxUntil = 0;
      if (plan === "no_ads_vip" || plan === "pro_vip" || plan === "both") {
        users[email].noAdsVipUntil = Math.max(now, users[email].noAdsVipUntil || 0) + addMs;
        maxUntil = Math.max(maxUntil, users[email].noAdsVipUntil);
      }
      if (plan === "adult_vip" || plan === "both") {
        users[email].adultVipUntil = Math.max(now, users[email].adultVipUntil || 0) + addMs;
        maxUntil = Math.max(maxUntil, users[email].adultVipUntil);
      }
      users[email].activePlanUntil = maxUntil;
      users[email].activePlanDays = days;
      users[email].activePlanTier = plan === "pro_vip" ? "pro" : (plan === "adult_vip" ? "adult_vip" : "vip");
      users[email].activePlanName = plan === "pro_vip" ? `Pro (${days}j)` : (plan === "adult_vip" ? `Adulte +18 (${days}j)` : `VIP (${days}j)`);
      users[email].planMaxScreens = (plan === "no_ads_vip" || plan === "both") ? 4 : 2;
      const feats = ["no_ads", "hd_4k"];
      if (plan !== "adult_vip") feats.push("offline_download", "multi_profile", "watch_party");
      if (plan === "no_ads_vip" || plan === "both") feats.push("family_share");
      if (plan === "adult_vip" || plan === "both") feats.push("adult_pro");
      users[email].planFeatures = feats;
    }
    await writeJson(USERS_FILE, users);

    if (plan !== "revoke") {
      const ledger = await readJson(LEDGER_FILE, []);
      const list = Array.isArray(ledger) ? ledger : [];
      list.unshift({
        id: `adm_vip_${now}`,
        type: plan,
        email,
        days,
        amountFcfa: 0,
        note: `Activation Premium Admin (${plan}, ${days}j)`,
        ts: now
      });
      await writeJson(LEDGER_FILE, list.slice(0, 200));
    }
    return Response.json({ ok: true, user: users[email] }, { status: 200, headers: cors });
  }

  if (action === "ad_save") {
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const title = String(body.title || "").trim().slice(0, 100);
    const text = String(body.text || "").trim().slice(0, 260);
    const linkUrl = String(body.linkUrl || "").trim().slice(0, 300);
    const imageUrl = String(body.imageUrl || "").trim().slice(0, 300);
    const placement = String(body.placement || "home_top").slice(0, 36);
    const positionOrder = Math.max(1, Math.min(99, Number(body.positionOrder) || 1));
    const triggerAction = ["delay", "route_change", "before_play", "on_exit_player"].includes(body.triggerAction)
      ? body.triggerAction
      : "delay";
    const triggerDelaySec = Math.max(0, Math.min(600, Number(body.triggerDelaySec) || 6));
    const repeatMinutes = Math.max(0, Math.min(10080, Number(body.repeatMinutes ?? 30) || 0));
    const autoCloseSec = Math.max(0, Math.min(120, Number(body.autoCloseSec ?? 8) || 0));
    const splashDurationSec = Math.max(3, Math.min(30, Number(body.splashDurationSec) || 5));
    const splashFrequency = body.splashFrequency === "once_per_day" ? "once_per_day" : "cold_startup";
    if (!title) return Response.json({ error: "Titre requis." }, { status: 400, headers: cors });

    const id = body.id ? String(body.id) : `ad_${Date.now()}`;
    const existingIdx = list.findIndex((a) => a.id === id);
    const prev = existingIdx >= 0 ? list[existingIdx] : {};
    const entry = {
      ...prev,
      id,
      title,
      text,
      linkUrl,
      imageUrl,
      placement,
      positionOrder,
      triggerAction,
      triggerDelaySec,
      repeatMinutes,
      autoCloseSec,
      splashDurationSec,
      splashFrequency,
      active: body.active !== false,
      updatedAt: Date.now()
    };
    if (existingIdx >= 0) list[existingIdx] = entry;
    else list.unshift(entry);
    await writeJson(ADS_FILE, list);
    return Response.json({ ok: true, ad: entry }, { status: 200, headers: cors });
  }

  if (action === "ad_toggle") {
    const ads = await readJson(ADS_FILE, []);
    const list = Array.isArray(ads) ? ads : [];
    const item = list.find((a) => a.id === String(body.id || ""));
    if (!item) return Response.json({ error: "Publicité introuvable." }, { status: 404, headers: cors });
    item.active = Boolean(body.active);
    await writeJson(ADS_FILE, list);
    return Response.json({ ok: true, active: item.active }, { status: 200, headers: cors });
  }

  if (action === "ad_delete") {
    const ads = await readJson(ADS_FILE, []);
    const next = (Array.isArray(ads) ? ads : []).filter((a) => a.id !== String(body.id || ""));
    await writeJson(ADS_FILE, next);
    return Response.json({ ok: true }, { status: 200, headers: cors });
  }

  if (action === "toggle_ads") {
    const enabled = body.enabled !== false;
    await writeJson(ADS_GLOBAL_FILE, { ads_enabled: enabled, updatedAt: Date.now() });
    return Response.json({ ok: true, ads_enabled: enabled }, { status: 200, headers: cors });
  }

  if (action === "ad_network_save") {
    const provider = String(body.provider || "adsterra").slice(0, 32);
    const scriptUrl = String(body.scriptUrl || "").trim().slice(0, 400);
    const smartlinkUrl = String(body.smartlinkUrl || "").trim().slice(0, 400);
    if (scriptUrl && !scriptUrl.startsWith("https://")) {
      return Response.json({ error: "L'URL du script doit commencer par https://" }, { status: 400, headers: cors });
    }
    if (smartlinkUrl && !smartlinkUrl.startsWith("https://")) {
      return Response.json({ error: "L'URL Smartlink doit commencer par https://" }, { status: 400, headers: cors });
    }
    const entry = { provider, scriptUrl, smartlinkUrl, enabled: Boolean(body.enabled), updatedAt: Date.now() };
    await writeJson(AD_NETWORK_FILE, entry);
    return Response.json({ ok: true, adNetwork: entry }, { status: 200, headers: cors });
  }

  if (action === "moviebox_token_save") {
    try {
      const tokenStatus = await saveMovieboxToken(body.token);
      return Response.json({ ok: true, tokenStatus }, { status: 200, headers: cors });
    } catch (err) {
      return Response.json({ error: String(err.message || err) }, { status: 400, headers: cors });
    }
  }

  if (action === "plan_save") {
    const plansMap = await getDynamicPlansMap();
    const rawId = String(body.id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 40);
    const id = rawId || `plan_${Date.now()}`;
    const name = String(body.name || "").trim().slice(0, 60);
    if (!name) return Response.json({ error: "Nom de l'abonnement requis." }, { status: 400, headers: cors });
    const amountNum = Math.max(0, Number(body.amount ?? body.priceFcfa) || 0);
    const days = Math.max(1, Math.min(1825, Number(body.days) || 30));
    const maxScreens = Math.max(1, Math.min(10, Number(body.maxScreens) || (days >= 7 ? 3 : 2)));
    const validFeatureSet = new Set(PLAN_FEATURES_CATALOG.map((f) => f.id));
    const features = Array.isArray(body.features)
      ? Array.from(new Set(body.features.map((f) => String(f)).filter((f) => validFeatureSet.has(f))))
      : (plansMap[id]?.features || ["no_ads"]);
    const type = (body.type === "adult_vip" || (features.includes("adult_pro") && !features.includes("no_ads")))
      ? "adult_vip"
      : (body.type === "pro_vip" ? "pro_vip" : "no_ads_vip");
    const entry = {
      id,
      type,
      tier: type === "adult_vip" ? "adult_vip" : (type === "pro_vip" ? "pro" : "vip"),
      name,
      amount: amountNum.toFixed(2),
      currency: "XAF",
      days,
      maxScreens,
      maxProfiles: type === "no_ads_vip" ? 5 : (type === "pro_vip" ? 3 : 1),
      badge: String(body.badge || "").trim().slice(0, 28),
      active: body.active !== false,
      order: Math.max(1, Number(body.order) || (plansMap[id]?.order) || Object.keys(plansMap).length + 1),
      features,
      updatedAt: Date.now()
    };
    plansMap[id] = entry;
    await writeJson(KEY_DYNAMIC_PLANS, plansMap);
    return Response.json({ ok: true, plan: entry, plans: await getDynamicPlansList(true) }, { status: 200, headers: cors });
  }

  if (action === "plan_delete") {
    const targetId = String(body.id || "").trim();
    if (!targetId) return Response.json({ error: "ID requis." }, { status: 400, headers: cors });
    const plansMap = await getDynamicPlansMap();
    delete plansMap[targetId];
    await writeJson(KEY_DYNAMIC_PLANS, plansMap);
    return Response.json({ ok: true, plans: await getDynamicPlansList(true) }, { status: 200, headers: cors });
  }

  if (action === "promo_save") {
    const plansMap = await getDynamicPlansMap();
    const planId = String(body.planId || "no_ads_7d").trim();
    if (!plansMap[planId]) {
      return Response.json({ error: "Abonnement sélectionné introuvable." }, { status: 400, headers: cors });
    }
    const promo = {
      active: Boolean(body.active),
      planId,
      promoDurationDays: Math.max(1, Math.min(365, Number(body.promoDurationDays) || plansMap[planId].days || 7)),
      label: String(body.label || `Promo ${plansMap[planId].name}`).trim().slice(0, 80),
      startsAt: body.startsAt ? (Number(new Date(body.startsAt).getTime()) || 0) : 0,
      endsAt: body.endsAt ? (Number(new Date(body.endsAt).getTime()) || 0) : 0,
      updatedAt: Date.now()
    };
    await writeJson(KEY_ACTIVE_PROMO, promo);
    return Response.json({ ok: true, promo: await getActivePromoConfig() }, { status: 200, headers: cors });
  }

  if (action === "channel_health_scan") {
    const source = String(body.source || "easyplay").toLowerCase();
    const offset = Math.max(0, Number(body.offset) || 0);
    const limit = Math.max(1, Math.min(35, Number(body.limit) || 20));
    const reset = Boolean(body.reset) || offset === 0;

    const [disabledMap, existingReport] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] })
    ]);
    const dis = disabledMap && typeof disabledMap === "object" ? disabledMap : {};

    let catalogPool = [];
    if (source === "adult" || source === "all") {
      const adultList = await buildAdultLiveChannelsCatalog().catch(() => []);
      catalogPool.push(...(adultList || []).map((c) => ({ ...c, _srcKind: "adult" })));
    }
    if (source === "easyplay" || source === "all") {
      const easyList = await fetchEasyplayLiveCatalog("live").catch(() => []);
      catalogPool.push(...(easyList || []).map((c) => ({ ...c, _srcKind: "easyplay" })));
    }
    catalogPool = catalogPool.filter((c) => c && !dis[c.id]);

    const slice = catalogPool.slice(offset, offset + limit);
    const scannedResults = [];
    for (let i = 0; i < slice.length; i += 4) {
      const group = slice.slice(i, i + 4);
      const batchRes = await Promise.all(group.map(async (ch) => {
        const started = Date.now();
        try {
          if (ch._srcKind === "adult" && String(ch.url || "").startsWith("movibox-live:")) {
            const rk = String(ch.url).slice("movibox-live:".length);
            const r = await resolveMoviboxLiveChannel(rk);
            return {
              id: ch.id,
              name: ch.name,
              group: ch.group || "Chaînes TV +18",
              source: "adult",
              status: r?.url ? "online" : "dead",
              reason: r?.url ? `OK (${r.streamFormat || "video"})` : "Aucune source vidéo valide",
              latencyMs: Date.now() - started,
              checkedAt: Date.now()
            };
          }
          const r = await resolveEasyplayStream({
            xtreamId: ch.xtreamId || String(ch.id || "").replace(/^xtream:/i, ""),
            name: ch.name,
            group: ch.group,
            allowFallback: false
          });
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: "easyplay",
            status: r?.ok ? "online" : "dead",
            reason: r?.ok ? `OK (${r.streamFormat || "hls"})` : (r?.error || `HTTP ${r?.upstreamStatus || 503}`),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        } catch (err) {
          return {
            id: ch.id,
            name: ch.name,
            group: ch.group || "Live TV",
            source: ch._srcKind || "easyplay",
            status: "dead",
            reason: String(err?.message || "Erreur réseau").slice(0, 80),
            latencyMs: Date.now() - started,
            checkedAt: Date.now()
          };
        }
      }));
      scannedResults.push(...batchRes);
    }

    const prevMap = new Map(
      (!reset && Array.isArray(existingReport?.channels) ? existingReport.channels : []).map((c) => [c.id, c])
    );
    for (const r of scannedResults) {
      prevMap.set(r.id, r);
    }
    const mergedList = Array.from(prevMap.values());
    const onlineCount = mergedList.filter((c) => c.status === "online" && !dis[c.id]).length;
    const deadCount = mergedList.filter((c) => c.status === "dead" && !dis[c.id]).length;
    const nextReport = {
      scannedAt: Date.now(),
      totalAvailable: catalogPool.length,
      total: mergedList.length,
      onlineCount,
      deadCount,
      channels: mergedList
    };
    await writeJson(KEY_CHANNEL_HEALTH, nextReport);
    return Response.json({
      ok: true,
      scannedCount: slice.length,
      nextOffset: offset + slice.length,
      totalAvailable: catalogPool.length,
      done: offset + slice.length >= catalogPool.length || slice.length === 0,
      report: nextReport
    }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "channel_health_action") {
    const mode = String(body.mode || "").toLowerCase();
    const chId = String(body.id || "").trim();
    const [disabledRaw, reportRaw] = await Promise.all([
      readJson(KEY_DISABLED_CHANNELS, {}),
      readJson(KEY_CHANNEL_HEALTH, { scannedAt: 0, total: 0, onlineCount: 0, deadCount: 0, channels: [] })
    ]);
    const dis = disabledRaw && typeof disabledRaw === "object" ? { ...disabledRaw } : {};
    const report = reportRaw && typeof reportRaw === "object" ? { ...reportRaw } : { channels: [] };
    const list = Array.isArray(report.channels) ? report.channels : [];

    if (mode === "delete_all_dead") {
      let deletedCount = 0;
      for (const ch of list) {
        if (ch && ch.status === "dead" && !ch.kept && !dis[ch.id]) {
          dis[ch.id] = { id: ch.id, name: ch.name || "", group: ch.group || "", deletedAt: Date.now() };
          ch.decision = "deleted";
          deletedCount++;
        }
      }
      await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
      return Response.json({ ok: true, deletedCount, disabledCount: Object.keys(dis).length }, { status: 200, headers: cors });
    }

    if (!chId) return Response.json({ error: "Identifiant chaîne requis." }, { status: 400, headers: cors });
    if (mode === "delete") {
      dis[chId] = { id: chId, name: String(body.name || ""), group: String(body.group || ""), deletedAt: Date.now() };
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "deleted"; ch.kept = false; }
      }
    } else if (mode === "keep") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { ch.decision = "kept"; ch.kept = true; }
      }
    } else if (mode === "restore") {
      delete dis[chId];
      for (const ch of list) {
        if (ch && ch.id === chId) { delete ch.decision; delete ch.kept; }
      }
    } else {
      return Response.json({ error: "Mode invalide (keep/delete/restore/delete_all_dead)." }, { status: 400, headers: cors });
    }

    await Promise.all([writeJson(KEY_DISABLED_CHANNELS, dis), writeJson(KEY_CHANNEL_HEALTH, { ...report, channels: list })]);
    return Response.json({ ok: true, id: chId, mode }, { status: 200, headers: cors });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}
