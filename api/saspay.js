import crypto from "node:crypto";
import {
  DEFAULT_SUBSCRIPTION_PLANS,
  appendAuditLog,
  getDynamicPlansList,
  getDynamicPlansMap,
  recordReferralUpgrade,
  resolvePlanById,
  storeGet,
  storeSet,
  withEntityLock
} from "./_store.js";
import {
  buildCorsHeaders,
  checkRateLimitAsync,
  getClientIp,
  getSessionFromRequest,
  getTrustedOrigin,
  isAdminRequest
} from "./_security.js";

const SASPAY_BASE = "https://api.saspay.me/api/v1";
const SUCCESS_STATUSES = new Set(["SUCCESS", "SUCCESSFUL", "COMPLETED", "PAID", "SUCCEEDED", "CONFIRMED"]);
const FAILED_STATUSES = new Set(["FAILED", "CANCELLED", "CANCELED", "EXPIRED", "REJECTED", "DECLINED"]);
const VIP_PLANS = DEFAULT_SUBSCRIPTION_PLANS;
const KEY_PAYMENT_EVENTS = "kibangou_payment_events";

function addDecimalStrings(aStr, bStr) {
  const aCents = Math.round(Number(aStr || 0) * 100);
  const bCents = Math.round(Number(bStr || 0) * 100);
  return ((aCents + bCents) / 100).toFixed(2);
}

async function recordPaymentEvent(evt) {
  try {
    const existing = (await storeGet(KEY_PAYMENT_EVENTS, [])) || [];
    const list = Array.isArray(existing) ? existing : [];
    list.unshift({
      id: `pevt_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      paymentId: String(evt.paymentId || ""),
      eventType: String(evt.eventType || "unknown"),
      status: String(evt.status || ""),
      verified: Boolean(evt.verified),
      email: String(evt.email || ""),
      amount: Number(evt.amount || 0),
      currency: String(evt.currency || ""),
      ts: Date.now()
    });
    await storeSet(KEY_PAYMENT_EVENTS, list.slice(0, 300));
  } catch {}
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
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function deliverPlanOnce(paymentId, metadata, amountStr, currency) {
  if (!paymentId) return { delivered: false, reason: "missing_payment_id" };
  const pid = String(paymentId).trim();

  return await withEntityLock(`payment_${pid}`, async () => {
    const deliveredMap = (await storeGet("kibangou_delivered_payments", {}, { strict: true })) || {};
    if (deliveredMap[pid]) {
      return { delivered: true, alreadyDelivered: true };
    }

    const plansMap = await getDynamicPlansMap();
    const buyerEmail = String(metadata?.buyerEmail || metadata?.email || "").trim().toLowerCase();
    const targetEmail = String(metadata?.targetEmail || metadata?.recipientEmail || metadata?.email || "").trim().toLowerCase();
    const isGift = Boolean(metadata?.isGift && buyerEmail && targetEmail && buyerEmail !== targetEmail);
    const planId = String(metadata?.plan || "vip_1m");
    const planDef = resolvePlanById(plansMap, planId) || VIP_PLANS.vip_1m;

    const matchedAdultId = planDef.durationKey ? `adult_${planDef.durationKey}` : "";
    const adultAddon = (matchedAdultId && plansMap[matchedAdultId]) || plansMap.adult_1m || VIP_PLANS.adult_1m;
    const includeAdult = planDef.type !== "adult_vip" && Boolean(metadata?.includeAdult);
    const expectedAmount = Number(includeAdult ? addDecimalStrings(planDef.amount, adultAddon.amount) : planDef.amount);
    const expectedCurrency = String(planDef.currency || "XAF").toUpperCase();

    if (amountStr !== undefined && amountStr !== null && String(amountStr).trim() !== "") {
      const paidNum = Number(amountStr);
      const paidCurrency = String(currency || expectedCurrency).trim().toUpperCase();
      if (!Number.isFinite(paidNum) || paidNum + 0.01 < expectedAmount || paidCurrency !== expectedCurrency) {
        await appendAuditLog({
          action: "saspay_amount_mismatch",
          actor: buyerEmail || "saspay",
          target: pid,
          detail: `paid=${paidNum} ${paidCurrency} expected=${expectedAmount} ${expectedCurrency}`,
          severity: "critical"
        });
        return { delivered: false, reason: "amount_or_currency_mismatch" };
      }
    }

    const days = Math.max(1, Number(planDef.days) || Number(metadata?.days) || 30);
    const adultDays = Math.max(1, Number(adultAddon?.days) || Number(metadata?.adultDays) || days);
    const planFeatures = Array.isArray(planDef.features) ? [...planDef.features] : ["no_ads"];
    if (includeAdult && !planFeatures.includes("adult_pro")) planFeatures.push("adult_pro");
    const planTier = planDef.tier || (planDef.type === "pro_vip" ? "pro" : (planDef.type === "adult_vip" ? "adult_vip" : "vip"));
    const planMaxScreens = Math.max(1, Number(planDef.maxScreens) || (planTier === "vip" ? 4 : 2));

    if (targetEmail) {
      const users = (await storeGet("kibangou_users", {}, { strict: true })) || {};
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
      id: `sas_${pid}`,
      type: planDef.type,
      email: targetEmail || buyerEmail || "client",
      buyerEmail: buyerEmail || undefined,
      isGift,
      days,
      amountFcfa: Number(amountStr) || expectedAmount || 0,
      currency: expectedCurrency,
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
        amountFcfa: Number(amountStr) || expectedAmount || 0,
        paymentId: pid
      });
    }

    deliveredMap[pid] = { ts: Date.now(), email: targetEmail, buyerEmail, isGift, plan: planDef.id, amount: Number(amountStr) || expectedAmount, currency: expectedCurrency };
    await storeSet("kibangou_delivered_payments", deliveredMap);
    await recordPaymentEvent({ paymentId: pid, eventType: "plan_delivered", status: "SUCCESS", verified: true, email: targetEmail || buyerEmail, amount: Number(amountStr) || expectedAmount, currency: expectedCurrency });
    return { delivered: true, alreadyDelivered: false, isGift, targetEmail };
  });
}

function verifyWebhookSignature(rawBody, signature, timestamp, secret) {
  if (!secret || !signature || !timestamp) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
    return false;
  }
  const expected = crypto.createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const cleanSig = String(signature).trim().replace(/^sha256=/i, "").toLowerCase();
  const a = Buffer.from(cleanSig);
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
  const url = new URL(request.url, "https://kibangoutv.online");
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
    const res = await fetch(`${SASPAY_BASE}/countries/`, { signal: AbortSignal.timeout(10000) }).catch(() => null);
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
    const rl = await checkRateLimitAsync(request, "saspay_verify", 20, 60_000);
    if (!rl.ok) {
      return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });
    }
    const session = getSessionFromRequest(request);
    const admin = isAdminRequest(request);
    if (!session?.email && !admin) {
      return Response.json({ error: "Authentification requise pour vérifier un paiement." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const paymentId = (url.searchParams.get("payment_id") || "").trim();
    if (!paymentId || !/^[a-zA-Z0-9_-]{3,120}$/.test(paymentId)) {
      return Response.json({ error: "payment_id invalide ou manquant." }, { status: 400, headers: cors });
    }
    const r = await saspayFetch(`/payments/${encodeURIComponent(paymentId)}/verify/`);
    if (!r.ok) {
      return Response.json(r.data, { status: r.status, headers: cors });
    }
    const payload = r.data?.data || r.data || {};
    const ownerEmail = String(
      payload?.metadata?.buyerEmail || payload?.metadata?.email || payload?.customer?.email || payload?.customer_email || ""
    ).trim().toLowerCase();
    const targetEmail = String(payload?.metadata?.targetEmail || "").trim().toLowerCase();
    const sessionEmail = String(session?.email || "").trim().toLowerCase();
    if (!admin && ownerEmail && sessionEmail !== ownerEmail && sessionEmail !== targetEmail) {
      return Response.json({ error: "Accès refusé à cette transaction." }, { status: 403, headers: { ...cors, "Cache-Control": "no-store" } });
    }

    const rawStatus = String(payload.status || payload.state || "").toUpperCase();
    const status = SUCCESS_STATUSES.has(rawStatus) ? "SUCCESS" : (FAILED_STATUSES.has(rawStatus) ? "FAILED" : rawStatus);
    await recordPaymentEvent({
      paymentId,
      eventType: "verify_poll",
      status,
      verified: true,
      email: ownerEmail || sessionEmail,
      amount: Number(payload.net_amount || payload.charged || payload.amount || 0),
      currency: payload.currency || "XAF"
    });
    if (status === "SUCCESS") {
      await deliverPlanOnce(paymentId, payload.metadata || {}, payload.net_amount || payload.charged || payload.amount, payload.currency);
    }
    const safePayment = {
      id: payload.id || paymentId,
      status,
      currency: payload.currency || "XAF",
      amount: payload.amount || payload.charged || null,
      plan: payload?.metadata?.plan || null
    };
    return Response.json({ ok: true, status, rawStatus, payment: safePayment }, { status: 200, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  if (action === "sync_user") {
    const rl = await checkRateLimitAsync(request, "saspay_sync", 10, 60_000);
    if (!rl.ok) {
      return Response.json({ error: "Trop de requêtes." }, { status: 429, headers: cors });
    }
    const session = getSessionFromRequest(request);
    const admin = isAdminRequest(request);
    if (!session?.email && !admin) {
      return Response.json({ error: "Authentification requise." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
    }
    const requestedEmail = (url.searchParams.get("email") || session?.email || "").trim().toLowerCase();
    const email = admin ? requestedEmail : String(session.email).trim().toLowerCase();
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
    return Response.json({ ok: true, configured: Boolean(process.env.SASPAY_WEBHOOK_SECRET) }, { status: 200, headers: cors });
  }

  return Response.json({ error: "Unknown action" }, { status: 400, headers: cors });
}

export async function POST(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "";

  if (action === "webhook") {
    const rawBody = await request.text();
    const signature = request.headers.get("x-webhook-signature") || "";
    const timestamp = request.headers.get("x-webhook-timestamp") || "";
    const secret = String(process.env.SASPAY_WEBHOOK_SECRET || "").trim();
    let evt = {};
    try {
      evt = JSON.parse(rawBody || "{}");
    } catch {
      return Response.json({ error: "JSON webhook invalide." }, { status: 400, headers: cors });
    }
    const evtName = String(evt.event || "").toLowerCase();
    const evtStatus = String(evt.data?.status || "").toUpperCase();

    if (!secret) {
      await appendAuditLog({
        action: "saspay_webhook_unconfigured",
        actor: getClientIp(request),
        detail: evtName || "empty",
        severity: "warn"
      }).catch(() => {});
      return Response.json({ error: "SASPAY_WEBHOOK_SECRET non configuré côté serveur." }, { status: 503, headers: cors });
    }

    if (!verifyWebhookSignature(rawBody, signature, timestamp, secret)) {
      await appendAuditLog({
        action: "saspay_webhook_invalid_signature",
        actor: getClientIp(request),
        target: String(evt.data?.id || ""),
        severity: "critical"
      }).catch(() => {});
      return Response.json({ error: "Signature webhook invalide ou expirée." }, { status: 401, headers: cors });
    }

    await recordPaymentEvent({
      paymentId: evt.data?.id || "",
      eventType: evtName || "webhook",
      status: evtStatus,
      verified: true,
      email: evt.data?.metadata?.targetEmail || evt.data?.metadata?.email || "",
      amount: Number(evt.data?.net_amount || evt.data?.charged || evt.data?.amount || 0),
      currency: evt.data?.currency || "XAF"
    });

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

  const rlPay = await checkRateLimitAsync(request, "saspay_checkout", 15, 60_000);
  if (!rlPay.ok) {
    return Response.json({ error: "Trop de requêtes de paiement." }, { status: 429, headers: cors });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Payload invalide." }, { status: 400, headers: cors });
  }

  const session = getSessionFromRequest(request);
  const plansMap = await getDynamicPlansMap();
  const plan = resolvePlanById(plansMap, body.plan) || VIP_PLANS.vip_1m;
  const matchedAdultId = plan.durationKey ? `adult_${plan.durationKey}` : "";
  const adultAddon = (matchedAdultId && plansMap[matchedAdultId]) || plansMap.adult_1m || VIP_PLANS.adult_1m;
  const includeAdult = plan.type !== "adult_vip" && Boolean(body.includeAdult);
  const finalAmount = includeAdult ? addDecimalStrings(plan.amount, adultAddon.amount) : plan.amount;
  const serverCurrency = String(plan.currency || "XAF").toUpperCase();

  const email = String(session?.email || body.email || "").trim().toLowerCase();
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
  const name = String(body.name || session?.name || email.split("@")[0] || "Client KibangouTV").trim().slice(0, 80);
  const txMetadata = { email, buyerEmail: email, targetEmail, isGift, plan: plan.id, days: plan.days, adultDays: adultAddon.days, includeAdult };

  const origin = getTrustedOrigin(request);

  if (action === "checkout") {
    const idempotencyKey = String(body.idempotencyKey || crypto.randomUUID());
    const r = await saspayFetch("/checkout-sessions/", {
      method: "POST",
      idempotencyKey,
      body: {
        amount: finalAmount,
        currency: serverCurrency,
        description: finalDesc,
        customer_email: email,
        customer_name: name,
        customer_phone: body.phone ? String(body.phone).trim().slice(0, 24) : undefined,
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
        currency: serverCurrency,
        country: String(body.country || "CG").trim().toUpperCase().slice(0, 2) || "CG",
        network: String(body.network || "mtn_cg").trim().toLowerCase().slice(0, 32) || "mtn_cg",
        description: finalDesc,
        customer: {
          email,
          first_name: name.split(" ")[0] || "Client",
          last_name: name.split(" ").slice(1).join(" ") || "KibangouTV",
          phone: String(body.phone || "").trim().slice(0, 24)
        },
        metadata: txMetadata
      }
    });
    return Response.json(r.data, { status: r.status, headers: cors });
  }

  return Response.json({ error: "Action SasPay inconnue." }, { status: 400, headers: cors });
}
