import crypto from "node:crypto";
import {
  DEFAULT_SUBSCRIPTION_PLANS,
  getDynamicPlansList,
  getDynamicPlansMap,
  recordReferralUpgrade,
  resolvePlanById,
  storeGet,
  storeSet
} from "./_store.js";
import { buildCorsHeaders } from "./_security.js";

const SASPAY_BASE = "https://api.saspay.me/api/v1";
const SUCCESS_STATUSES = new Set(["SUCCESS", "SUCCESSFUL", "COMPLETED", "PAID", "SUCCEEDED", "CONFIRMED"]);
const FAILED_STATUSES = new Set(["FAILED", "CANCELLED", "CANCELED", "EXPIRED", "REJECTED", "DECLINED"]);
const VIP_PLANS = DEFAULT_SUBSCRIPTION_PLANS;

function addDecimalStrings(aStr, bStr) {
  const aCents = Math.round(Number(aStr || 0) * 100);
  const bCents = Math.round(Number(bStr || 0) * 100);
  return ((aCents + bCents) / 100).toFixed(2);
}

async function saspayFetch(pathStr, { method = "GET", body = null, idempotencyKey = "" } = {}) {
  const apiKey = process.env.SASPAY_API_KEY || "";
  if (!apiKey) {
    return { status: 503, ok: false, data: { error: { message: "Clé API SasPay (SASPAY_API_KEY) non configurée côté serveur." } } };
  }
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json"
  };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

  const res = await fetch(`${SASPAY_BASE}${pathStr}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function deliverPlanOnce(paymentId, metadata, amountStr, currency) {
  if (!paymentId) return { delivered: false };
  const deliveredMap = await storeGet("kibangou_delivered_payments", {});
  if (deliveredMap[paymentId]) {
    return { delivered: true, alreadyDelivered: true };
  }

  const plansMap = await getDynamicPlansMap();
  const buyerEmail = String(metadata?.buyerEmail || metadata?.email || "").trim().toLowerCase();
  const targetEmail = String(metadata?.targetEmail || metadata?.recipientEmail || metadata?.email || "").trim().toLowerCase();
  const isGift = Boolean(metadata?.isGift && buyerEmail && targetEmail && buyerEmail !== targetEmail);
  const planId = String(metadata?.plan || "vip_1m");
  const planDef = resolvePlanById(plansMap, planId) || VIP_PLANS.vip_1m;
  const days = Math.max(1, Number(metadata?.days) || planDef.days);
  const adultDays = Math.max(1, Number(metadata?.adultDays) || days);
  const includeAdult = Boolean(metadata?.includeAdult);
  const planFeatures = Array.isArray(planDef.features) ? [...planDef.features] : ["no_ads"];
  if (includeAdult && !planFeatures.includes("adult_pro")) planFeatures.push("adult_pro");
  const planTier = planDef.tier || (planDef.type === "pro_vip" ? "pro" : (planDef.type === "adult_vip" ? "adult_vip" : "vip"));
  const planMaxScreens = Math.max(1, Number(planDef.maxScreens) || (planTier === "vip" ? 4 : 2));

  if (targetEmail) {
    const users = await storeGet("kibangou_users", {});
    if (!users[targetEmail]) {
      users[targetEmail] = { email: targetEmail, name: targetEmail.split("@")[0], provider: "saspay", createdAt: Date.now(), lastSeen: Date.now() };
    }
    const now = Date.now();
    if (planDef.type === "adult_vip") {
      const nextUntil = Math.max(now, users[targetEmail].adultVipUntil || 0) + days * 86400000;
      users[targetEmail].adultVipUntil = nextUntil;
      users[targetEmail].activePlanUntil = Math.max(nextUntil, Number(users[targetEmail].activePlanUntil || 0));
    } else {
      const nextUntil = Math.max(now, users[targetEmail].noAdsVipUntil || 0) + days * 86400000;
      users[targetEmail].noAdsVipUntil = nextUntil;
      users[targetEmail].activePlanUntil = Math.max(nextUntil, Number(users[targetEmail].activePlanUntil || 0));
      if (includeAdult || planFeatures.includes("adult_pro")) {
        users[targetEmail].adultVipUntil = Math.max(now, users[targetEmail].adultVipUntil || 0) + (includeAdult ? adultDays : days) * 86400000;
      }
    }
    const curTierRank = String(users[targetEmail].activePlanTier || "") === "vip" && (users[targetEmail].noAdsVipUntil || 0) > now ? 3 : (String(users[targetEmail].activePlanTier || "") === "pro" ? 2 : 1);
    const nextTierRank = planTier === "vip" ? 3 : (planTier === "pro" ? 2 : 1);
    if (nextTierRank >= curTierRank || !users[targetEmail].activePlanTier) {
      users[targetEmail].activePlanTier = planTier;
      users[targetEmail].planMaxScreens = planMaxScreens;
      users[targetEmail].activePlanId = planDef.id;
      users[targetEmail].activePlanName = planDef.name;
      users[targetEmail].activePlanDays = days;
    } else {
      users[targetEmail].planMaxScreens = Math.max(planMaxScreens, Number(users[targetEmail].planMaxScreens) || 1);
    }
    users[targetEmail].planFeatures = Array.from(new Set([...(Array.isArray(users[targetEmail].planFeatures) ? users[targetEmail].planFeatures : []), ...planFeatures]));
    await storeSet("kibangou_users", users);
  }

  const ledger = await storeGet("kibangou_ledger", []);
  const list = Array.isArray(ledger) ? ledger : [];
  list.unshift({
    id: `sas_${paymentId}`,
    type: planDef.type,
    email: targetEmail || buyerEmail || "client",
    buyerEmail: buyerEmail || undefined,
    isGift,
    days,
    amountFcfa: Number(amountStr) || 0,
    currency: currency || "XAF",
    note: `SasPay ${planDef.name}${includeAdult && planDef.type !== "adult_vip" ? " + Adulte +18 (30j)" : ""}${isGift ? ` (Offert par ${buyerEmail})` : ""}`,
    ts: Date.now()
  });
  await storeSet("kibangou_ledger", list.slice(0, 200));

  if (targetEmail) {
    await recordReferralUpgrade({
      buyerEmail: targetEmail,
      planId: planDef.id,
      planType: planDef.type,
      days,
      amountFcfa: Number(amountStr) || Number(planDef.amount) || 0,
      paymentId: String(paymentId)
    });
  }

  deliveredMap[paymentId] = { ts: Date.now(), email: targetEmail, buyerEmail, isGift, plan: planId };
  await storeSet("kibangou_delivered_payments", deliveredMap);
  return { delivered: true, alreadyDelivered: false, isGift, targetEmail };
}

function verifyWebhookSignature(rawBody, signature, timestamp, secret) {
  if (!secret || !signature || !timestamp) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
    return false;
  }
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(String(signature).toLowerCase());
  const b = Buffer.from(expected.toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: buildCorsHeaders(request, "GET, HEAD, POST, OPTIONS") });
}

export async function HEAD(request) {
  const cors = buildCorsHeaders(request, "GET, HEAD, POST, OPTIONS");
  return new Response(null, { status: 200, headers: cors });
}

export async function GET(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutvv2.vercel.app");
  const action = url.searchParams.get("action") || "config";

  if (action === "config") {
    const dynamicPlans = await getDynamicPlansList(false);
    return Response.json(
      {
        configured: Boolean(process.env.SASPAY_API_KEY),
        plans: dynamicPlans
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "countries") {
    const res = await fetch(`${SASPAY_BASE}/countries/`).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    return Response.json(data, { status: res ? res.status : 502, headers: cors });
  }

  if (action === "rates") {
    const r = await saspayFetch("/pricing/my-rates/");
    const rawList = Array.isArray(r.data?.data) ? r.data.data : (Array.isArray(r.data?.rates) ? r.data.rates : []);
    const iso3To2 = { COG: "CG", COD: "CD", CIV: "CI", CMR: "CM", SEN: "SN", GAB: "GA", BEN: "BJ", MLI: "ML", BFA: "BF", TGO: "TG", NER: "NE", GIN: "GN" };
    const normalized = rawList.map((rt) => {
      let cc = String(rt?.country_code || rt?.country || "").trim().toUpperCase();
      if (iso3To2[cc]) cc = iso3To2[cc];
      if (!cc && /congo.*brazza|^congo$/i.test(String(rt?.country_name || ""))) cc = "CG";
      return { ...rt, country_code: cc || rt?.country_code, country: cc || rt?.country };
    });
    const fallbackCongo = [
      { country_code: "CG", country_name: "Congo-Brazzaville", currency: "XAF", network_code: "mtn_cg", network_name: "MTN Mobile Money", payin: { available: true } },
      { country_code: "CG", country_name: "Congo-Brazzaville", currency: "XAF", network_code: "airtel_cg", network_name: "Airtel Money", payin: { available: true } }
    ];
    const hasCg = normalized.some((rt) => String(rt.country_code || "").toUpperCase() === "CG");
    const merged = hasCg ? normalized : [...fallbackCongo, ...normalized];
    return Response.json(
      { ...(typeof r.data === "object" && r.data ? r.data : {}), ok: true, data: merged },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (action === "verify") {
    const paymentId = (url.searchParams.get("payment_id") || "").trim();
    if (!paymentId) {
      return Response.json({ error: "payment_id requis." }, { status: 400, headers: cors });
    }
    const r = await saspayFetch(`/payments/${encodeURIComponent(paymentId)}/verify/`);
    if (!r.ok) {
      return Response.json(r.data, { status: r.status, headers: cors });
    }
    const payload = r.data?.data || r.data || {};
    const rawStatus = String(payload.status || payload.state || "").toUpperCase();
    const status = SUCCESS_STATUSES.has(rawStatus) ? "SUCCESS" : (FAILED_STATUSES.has(rawStatus) ? "FAILED" : rawStatus);
    if (status === "SUCCESS") {
      await deliverPlanOnce(paymentId, payload.metadata || {}, payload.net_amount || payload.charged || payload.amount, payload.currency);
    }
    return Response.json({ ok: true, status, rawStatus, payment: payload }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "sync_user") {
    const email = (url.searchParams.get("email") || "").trim().toLowerCase();
    if (!email) {
      return Response.json({ error: "email requis." }, { status: 400, headers: cors });
    }
    const r = await saspayFetch("/payments/?limit=30");
    if (!r.ok) {
      return Response.json({ ok: false, synced: 0 }, { status: 200, headers: cors });
    }
    const list = Array.isArray(r.data?.data) ? r.data.data : (Array.isArray(r.data?.results) ? r.data.results : (Array.isArray(r.data) ? r.data : []));
    let synced = 0;
    for (const p of list) {
      const pStatus = String(p?.status || p?.state || "").toUpperCase();
      const pEmail = String(p?.metadata?.email || p?.customer?.email || p?.customer_email || "").trim().toLowerCase();
      if (p?.id && pEmail === email && SUCCESS_STATUSES.has(pStatus)) {
        const resDel = await deliverPlanOnce(String(p.id), p.metadata || { email }, p.net_amount || p.charged || p.amount, p.currency);
        if (resDel.delivered && !resDel.alreadyDelivered) synced++;
      }
    }
    return Response.json({ ok: true, synced }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "webhook") {
    return Response.json({ ok: true, status: "ready" }, { status: 200, headers: cors });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}

export async function POST(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutvv2.vercel.app");
  const action = url.searchParams.get("action") || "";

  if (action === "webhook") {
    const rawBody = await request.text();
    const signature = request.headers.get("x-webhook-signature") || "";
    const timestamp = request.headers.get("x-webhook-timestamp") || "";
    const secret = process.env.SASPAY_WEBHOOK_SECRET || "";
    let evt = {};
    try {
      evt = JSON.parse(rawBody || "{}");
    } catch {
      evt = {};
    }
    const evtName = String(evt.event || "").toLowerCase();
    const evtStatus = String(evt.data?.status || "").toUpperCase();
    const isVerificationPing = !evt.data?.id && (!rawBody || evtName.includes("test") || evtName.includes("ping") || !evtName);

    if (!secret) {
      return Response.json({ received: true, verified: false, mode: isVerificationPing ? "ping" : "unconfigured" }, { status: 200, headers: cors });
    }

    if (!verifyWebhookSignature(rawBody, signature, timestamp, secret)) {
      if (isVerificationPing && !signature) {
        return Response.json({ received: true, verified: false, mode: "ping" }, { status: 200, headers: cors });
      }
      return Response.json({ error: "Signature webhook invalide ou expirée." }, { status: 401, headers: cors });
    }

    if ((evtName.includes("success") || evtName.includes("completed") || SUCCESS_STATUSES.has(evtStatus)) && evt.data?.id) {
      await deliverPlanOnce(
        String(evt.data.id),
        evt.data.metadata || {},
        evt.data.net_amount || evt.data.charged || evt.data.amount,
        evt.data.currency
      );
    }
    return Response.json({ received: true, verified: true }, { status: 200, headers: cors });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Payload invalide." }, { status: 400, headers: cors });
  }

  const plansMap = await getDynamicPlansMap();
  const plan = resolvePlanById(plansMap, body.plan) || VIP_PLANS.vip_1m;
  const matchedAdultId = plan.durationKey ? `adult_${plan.durationKey}` : "";
  const adultAddon = (matchedAdultId && plansMap[matchedAdultId]) || plansMap.adult_1m || VIP_PLANS.adult_1m;
  const includeAdult = plan.type !== "adult_vip" && Boolean(body.includeAdult);
  const finalAmount = includeAdult ? addDecimalStrings(plan.amount, adultAddon.amount) : plan.amount;
  const email = String(body.email || "").trim().toLowerCase();
  const recipientEmail = String(body.recipientEmail || body.giftEmail || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return Response.json({ error: "Adresse e-mail requise pour activer l'abonnement." }, { status: 400, headers: cors });
  }
  if (recipientEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return Response.json({ error: "Adresse e-mail du destinataire invalide." }, { status: 400, headers: cors });
  }
  const isGift = Boolean(recipientEmail && recipientEmail !== email);
  const targetEmail = isGift ? recipientEmail : email;
  const finalDesc = (includeAdult ? `${plan.name} + ${adultAddon.name}` : plan.name) + (isGift ? ` · Cadeau pour ${targetEmail}` : "");
  const name = String(body.name || email.split("@")[0] || "Client KibangouTV").trim();
  const txMetadata = { email, buyerEmail: email, targetEmail, isGift, plan: plan.id, days: plan.days, adultDays: adultAddon.days, includeAdult };

  const origin = (process.env.APP_URL || "https://kibangoutvv2.vercel.app").replace(/\/+$/, "");

  if (action === "checkout") {
    const r = await saspayFetch("/checkout-sessions/", {
      method: "POST",
      body: {
        amount: finalAmount,
        currency: String(body.currency || plan.currency),
        description: finalDesc,
        customer_email: email,
        customer_name: name,
        customer_phone: body.phone ? String(body.phone).trim() : undefined,
        return_url: `${origin}/?saspay_return=1`,
        metadata: txMetadata
      }
    });
    return Response.json(r.data, { status: r.status, headers: cors });
  }

  if (action === "softpay") {
    const idempotencyKey = String(body.idempotencyKey || crypto.randomUUID());
    const r = await saspayFetch("/payments/softpay/", {
      method: "POST",
      idempotencyKey,
      body: {
        amount: finalAmount,
        currency: String(body.currency || plan.currency),
        country: String(body.country || "CG").toUpperCase(),
        network: String(body.network || "mtn_cg"),
        description: finalDesc,
        customer: {
          email,
          first_name: name.split(" ")[0] || "Client",
          last_name: name.split(" ").slice(1).join(" ") || "KibangouTV",
          phone: String(body.phone || "")
        },
        metadata: txMetadata
      }
    });
    return Response.json(r.data, { status: r.status, headers: cors });
  }

  return Response.json({ error: "Action SasPay inconnue." }, { status: 400, headers: cors });
}
