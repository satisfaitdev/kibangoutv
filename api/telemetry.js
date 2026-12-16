import {
  buildAdminCorsHeaders,
  buildCorsHeaders,
  checkRateLimitAsync,
  getClientIp,
  isAdminMfaRequired
} from "./_security.js";
import {
  ADMIN_ROLES_MATRIX,
  authenticateAdminLogin,
  buildAdminHostOnlyCookie,
  createAdminSession,
  resolveAdminContext,
  revokeAdminSession,
  verifyTurnstileServerSide
} from "./_antibot_fraud.js";
import { appendAuditLog, getAuditLogs, storeGet, storeSet } from "./_store.js";

const MAX_EVENTS = 1000;
const KEY_TELEMETRY_SUMMARY = "kibangou_telemetry_summary";
const telemetryEvents = [];
const persistedTel = {
  hydrated: false,
  hydrating: null,
  dirty: false,
  flushTimer: null,
  totalClicks: 0,
  totalMoves: 0,
  totalPlays: 0,
  totalDownloads: 0,
  routesCount: {},
  clicksCount: {},
  recent: []
};

async function hydrateTelemetry() {
  if (persistedTel.hydrated) return;
  if (persistedTel.hydrating) return persistedTel.hydrating;
  persistedTel.hydrating = (async () => {
    try {
      const saved = await storeGet(KEY_TELEMETRY_SUMMARY, null);
      if (saved && typeof saved === "object") {
        persistedTel.totalClicks += Number(saved.totalClicks || 0);
        persistedTel.totalMoves += Number(saved.totalMoves || 0);
        persistedTel.totalPlays += Number(saved.totalPlays || 0);
        persistedTel.totalDownloads += Number(saved.totalDownloads || 0);
        for (const [k, v] of Object.entries(saved.routesCount || {})) {
          persistedTel.routesCount[k] = (persistedTel.routesCount[k] || 0) + Number(v || 0);
        }
        for (const [k, v] of Object.entries(saved.clicksCount || {})) {
          persistedTel.clicksCount[k] = (persistedTel.clicksCount[k] || 0) + Number(v || 0);
        }
        if (Array.isArray(saved.recent) && persistedTel.recent.length === 0) {
          persistedTel.recent = saved.recent.slice(-50);
        }
      }
    } catch {}
    persistedTel.hydrated = true;
    persistedTel.hydrating = null;
  })();
  return persistedTel.hydrating;
}

function trimCounterMap(obj, maxKeys = 60) {
  const sorted = Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, maxKeys);
  return Object.fromEntries(sorted);
}

function scheduleTelemetryPersist() {
  persistedTel.dirty = true;
  if (persistedTel.flushTimer) return;
  persistedTel.flushTimer = setTimeout(async () => {
    persistedTel.flushTimer = null;
    if (!persistedTel.dirty) return;
    persistedTel.dirty = false;
    try {
      await storeSet(KEY_TELEMETRY_SUMMARY, {
        totalClicks: persistedTel.totalClicks,
        totalMoves: persistedTel.totalMoves,
        totalPlays: persistedTel.totalPlays,
        totalDownloads: persistedTel.totalDownloads,
        routesCount: trimCounterMap(persistedTel.routesCount, 60),
        clicksCount: trimCounterMap(persistedTel.clicksCount, 60),
        recent: persistedTel.recent.slice(-40),
        updatedAt: Date.now()
      });
    } catch {}
  }, 4000);
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function summarizeMetric(name) {
  const vals = telemetryEvents
    .filter((e) => e.metric === name && typeof e.value === "number" && Number.isFinite(e.value))
    .map((e) => e.value)
    .sort((a, b) => a - b);
  if (!vals.length) return { count: 0, avg: null, p75: null, p95: null };
  const sum = vals.reduce((acc, v) => acc + v, 0);
  return {
    count: vals.length,
    avg: Math.round((sum / vals.length) * 100) / 100,
    p75: percentile(vals, 75),
    p95: percentile(vals, 95)
  };
}

function topCounts(filterFn, keyFn, limit = 10) {
  const map = new Map();
  for (const ev of telemetryEvents) {
    if (!filterFn(ev)) continue;
    const k = keyFn(ev) || "—";
    map.set(k, (map.get(k) || 0) + 1);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

export async function OPTIONS(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const act = url.searchParams.get("action") || "";
  const isAdm = act === "unlock" || act === "lock" || act === "admin_session" || act === "auth_meta";
  return new Response(null, {
    status: 204,
    headers: isAdm ? buildAdminCorsHeaders(request, "GET, POST, OPTIONS") : buildCorsHeaders(request, "GET, POST, OPTIONS")
  });
}

export async function POST(request) {
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "";
  const isAdmAction = action === "unlock" || action === "lock";
  const cors = isAdmAction
    ? buildAdminCorsHeaders(request, "GET, POST, OPTIONS")
    : buildCorsHeaders(request, "GET, POST, OPTIONS");

  try {
    const body = await request.json().catch(() => null);

    if (action === "unlock") {
      const rl = await checkRateLimitAsync(request, "admin_unlock", 5, 300_000);
      if (!rl.ok) {
        await appendAuditLog({
          action: "admin_unlock_rate_limited",
          actor: getClientIp(request),
          severity: "warn"
        }).catch(() => {});
        return Response.json(
          { error: "Trop de tentatives administrateur. Patientez 5 minutes." },
          { status: 429, headers: { ...cors, "Retry-After": String(rl.retryAfterSec), "Cache-Control": "no-store" } }
        );
      }

      const tsToken = body?.["cf-turnstile-response"] || body?.turnstileToken || request.headers.get("cf-turnstile-response") || "";
      if (process.env.TURNSTILE_SECRET) {
        const tsCheck = await verifyTurnstileServerSide({
          token: tsToken,
          expectedAction: "admin_login",
          clientIp: getClientIp(request)
        });
        if (!tsCheck.ok) {
          return Response.json(
            { error: tsCheck.error || "Vérification anti-bot refusée.", turnstileRequired: true },
            { status: 403, headers: { ...cors, "Cache-Control": "no-store" } }
          );
        }
      }

      const authRes = await authenticateAdminLogin({
        email: String(body?.email || ""),
        password: String(body?.password || ""),
        key: String(body?.key || ""),
        totpCode: String(body?.totp || body?.totpCode || "")
      });
      if (!authRes.ok) {
        await appendAuditLog({
          action: "admin_unlock_failed",
          actor: getClientIp(request),
          target: String(body?.email || "root"),
          detail: authRes.mfaRequired ? "MFA requis/invalide" : "Identifiants invalides",
          severity: "warn"
        }).catch(() => {});
        return Response.json(
          { error: authRes.error, mfaRequired: Boolean(authRes.mfaRequired) },
          { status: authRes.status || 401, headers: { ...cors, "Cache-Control": "no-store" } }
        );
      }

      const sess = await createAdminSession({
        adminId: authRes.adminId,
        email: authRes.email,
        name: authRes.name,
        role: authRes.role,
        req: request,
        ttlSec: 8 * 3600
      });
      const fwdProto = request.headers.get("x-forwarded-proto") || "";
      const isHttps = fwdProto ? fwdProto.split(",")[0].trim() === "https" : url.protocol === "https:";
      const cookie = buildAdminHostOnlyCookie(sess.token, isHttps, 8 * 3600);
      await appendAuditLog({
        action: "admin_unlock_success",
        actor: `${authRes.email} (${getClientIp(request)})`,
        target: sess.role,
        detail: `jti=${sess.jti}`,
        severity: "info"
      }).catch(() => {});
      return Response.json(
        {
          ok: true,
          mfaEnabled: isAdminMfaRequired(),
          role: sess.role,
          permissions: sess.permissions,
          csrfToken: sess.csrfToken,
          admin: {
            id: authRes.adminId,
            email: authRes.email,
            name: authRes.name,
            role: sess.role
          }
        },
        { status: 200, headers: { ...cors, "Set-Cookie": cookie, "Cache-Control": "no-store" } }
      );
    }

    if (action === "lock") {
      const ctx = await resolveAdminContext(request, { requireCsrf: false });
      if (ctx.ok && ctx.jti) {
        await revokeAdminSession(ctx.jti).catch(() => {});
        await appendAuditLog({
          action: "admin_session_logout",
          actor: `${ctx.email || ctx.adminId} (${getClientIp(request)})`,
          detail: `jti=${ctx.jti}`,
          severity: "info"
        }).catch(() => {});
      }
      const fwdProto = request.headers.get("x-forwarded-proto") || "";
      const isHttps = fwdProto ? fwdProto.split(",")[0].trim() === "https" : url.protocol === "https:";
      return Response.json(
        { ok: true },
        {
          status: 200,
          headers: {
            ...cors,
            "Set-Cookie": buildAdminHostOnlyCookie("", isHttps, 0),
            "Cache-Control": "no-store"
          }
        }
      );
    }

    const rlIngest = await checkRateLimitAsync(request, "telemetry_ingest", 90, 60_000);
    if (!rlIngest.ok) {
      return Response.json({ ok: false, error: "Trop de requêtes." }, { status: 429, headers: cors });
    }

    if (!body || typeof body !== "object") {
      return Response.json({ error: "Invalid payload" }, { status: 400, headers: cors });
    }

    await hydrateTelemetry();
    const entries = Array.isArray(body.events) ? body.events : [body];
    for (const raw of entries.slice(0, 30)) {
      if (!raw || typeof raw.metric !== "string") continue;
      if (telemetryEvents.length >= MAX_EVENTS) telemetryEvents.shift();
      const evObj = {
        metric: String(raw.metric).slice(0, 48),
        value: typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : Number(raw.value) || 0,
        label: typeof raw.label === "string" ? raw.label.slice(0, 120) : "",
        path: typeof raw.path === "string" ? raw.path.slice(0, 120) : "/",
        connection: typeof raw.connection === "string" ? raw.connection.slice(0, 24) : "unknown",
        device: typeof raw.device === "string" ? raw.device.slice(0, 24) : "web",
        ts: Date.now()
      };
      telemetryEvents.push(evObj);
      if (persistedTel.recent.length >= 50) persistedTel.recent.shift();
      persistedTel.recent.push(evObj);
      if (evObj.metric === "CLICK") {
        persistedTel.totalClicks++;
        const lbl = evObj.label || evObj.path || "—";
        persistedTel.clicksCount[lbl] = (persistedTel.clicksCount[lbl] || 0) + 1;
      } else if (evObj.metric === "PAGE_VIEW") {
        persistedTel.totalMoves++;
        const rPath = (evObj.path || "/").split("?")[0] || "/";
        persistedTel.routesCount[rPath] = (persistedTel.routesCount[rPath] || 0) + 1;
      } else if (evObj.metric === "PLAY_START") {
        persistedTel.totalPlays++;
      } else if (evObj.metric === "DOWNLOAD_CLICK") {
        persistedTel.totalDownloads++;
      }
    }
    scheduleTelemetryPersist();

    return Response.json({ ok: true, total: telemetryEvents.length }, { status: 200, headers: cors });
  } catch {
    return Response.json({ error: "Erreur télémétrie serveur." }, { status: 500, headers: cors });
  }
}

export async function GET(request) {
  const cors = buildAdminCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.online");
  const action = url.searchParams.get("action") || "";

  if (action === "auth_meta") {
    return Response.json(
      {
        ok: true,
        mfaRequired: isAdminMfaRequired(),
        turnstileSiteKey: String(process.env.TURNSTILE_SITE_KEY || "").trim()
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  const ctx = await resolveAdminContext(request, { requireCsrf: false });
  if (action === "admin_session") {
    if (!ctx.ok) {
      return Response.json(
        {
          ok: true,
          authenticated: false,
          mfaRequired: isAdminMfaRequired(),
          turnstileSiteKey: String(process.env.TURNSTILE_SITE_KEY || "").trim()
        },
        { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
      );
    }
    return Response.json(
      {
        ok: true,
        authenticated: true,
        role: ctx.role,
        permissions: ctx.permissions,
        csrfToken: ctx.csrfToken,
        rolesCatalog: Object.keys(ADMIN_ROLES_MATRIX),
        admin: {
          id: ctx.adminId,
          email: ctx.email,
          name: ctx.name,
          role: ctx.role
        }
      },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (!ctx.ok) {
    return Response.json({ error: ctx.error || "Accès réservé à l'administrateur." }, { status: ctx.status || 401, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  await hydrateTelemetry();
  const metrics = ["LCP", "FCP", "CLS", "INP", "TTFB", "BUFFER_STALL", "STREAM_ERROR"];
  const summary = {};
  for (const m of metrics) {
    summary[m] = summarizeMetric(m);
  }

  const totalClicks = persistedTel.totalClicks;
  const totalMoves = persistedTel.totalMoves;
  const totalPlays = persistedTel.totalPlays;
  const totalDownloads = persistedTel.totalDownloads;
  const topRoutes = Object.entries(persistedTel.routesCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));
  const topClicks = Object.entries(persistedTel.clicksCount)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, count]) => ({ name, count }));
  const auditLogs = await getAuditLogs(60).catch(() => []);

  return Response.json(
    {
      ok: true,
      admin: { name: ctx.name, email: ctx.email, role: ctx.role, csrfToken: ctx.csrfToken, permissions: ctx.permissions },
      totalEvents: telemetryEvents.length || persistedTel.recent.length,
      activity: { totalClicks, totalMoves, totalPlays, totalDownloads },
      topClicks,
      topRoutes,
      summary,
      recent: (telemetryEvents.length ? telemetryEvents : persistedTel.recent).slice(-50).reverse(),
      auditLogs
    },
    { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
  );
}
