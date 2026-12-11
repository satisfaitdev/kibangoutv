import {
  buildCorsHeaders,
  checkRateLimitAsync,
  getClientIp,
  isAdminMfaRequired,
  isAdminRequest,
  signHmacToken,
  verifyAdminCredentials
} from "./_security.js";
import { appendAuditLog, getAuditLogs } from "./_store.js";

const MAX_EVENTS = 1000;
const telemetryEvents = [];
const ADMIN_COOKIE = "kibangou_admin";

function signAdminToken(role = "superadmin") {
  return signHmacToken(
    { role, exp: Math.floor(Date.now() / 1000) + 86400 * 7 },
    { aud: "kibangoutv-admin" }
  );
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
  return new Response(null, { status: 204, headers: buildCorsHeaders(request, "GET, POST, OPTIONS") });
}

export async function POST(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  try {
    const url = new URL(request.url, "https://kibangoutv.online");
    const action = url.searchParams.get("action") || "";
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

      const authRes = verifyAdminCredentials({
        key: String(body?.key || ""),
        totpCode: String(body?.totp || body?.totpCode || "")
      });
      if (!authRes.ok) {
        await appendAuditLog({
          action: "admin_unlock_failed",
          actor: getClientIp(request),
          detail: authRes.mfaRequired ? "MFA requis/invalide" : "Clé invalide",
          severity: "warn"
        }).catch(() => {});
        return Response.json(
          { error: authRes.error, mfaRequired: Boolean(authRes.mfaRequired) },
          { status: authRes.status || 401, headers: { ...cors, "Cache-Control": "no-store" } }
        );
      }

      const token = signAdminToken("superadmin");
      const fwdProto = request.headers.get("x-forwarded-proto") || "";
      const isHttps = fwdProto ? fwdProto.split(",")[0].trim() === "https" : url.protocol === "https:";
      const cookie = `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${86400 * 7}${isHttps ? "; Secure" : ""}`;
      await appendAuditLog({
        action: "admin_unlock_success",
        actor: getClientIp(request),
        severity: "info"
      }).catch(() => {});
      return Response.json(
        { ok: true, mfaEnabled: isAdminMfaRequired() },
        { status: 200, headers: { ...cors, "Set-Cookie": cookie, "Cache-Control": "no-store" } }
      );
    }

    if (action === "lock") {
      const fwdProto = request.headers.get("x-forwarded-proto") || "";
      const isHttps = fwdProto ? fwdProto.split(",")[0].trim() === "https" : url.protocol === "https:";
      return Response.json(
        { ok: true },
        {
          status: 200,
          headers: {
            ...cors,
            "Set-Cookie": `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? "; Secure" : ""}`,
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

    const entries = Array.isArray(body.events) ? body.events : [body];
    for (const raw of entries.slice(0, 30)) {
      if (!raw || typeof raw.metric !== "string") continue;
      if (telemetryEvents.length >= MAX_EVENTS) telemetryEvents.shift();
      telemetryEvents.push({
        metric: String(raw.metric).slice(0, 48),
        value: typeof raw.value === "number" && Number.isFinite(raw.value) ? raw.value : Number(raw.value) || 0,
        label: typeof raw.label === "string" ? raw.label.slice(0, 120) : "",
        path: typeof raw.path === "string" ? raw.path.slice(0, 120) : "/",
        connection: typeof raw.connection === "string" ? raw.connection.slice(0, 24) : "unknown",
        device: typeof raw.device === "string" ? raw.device.slice(0, 24) : "web",
        ts: Date.now()
      });
    }

    return Response.json({ ok: true, total: telemetryEvents.length }, { status: 200, headers: cors });
  } catch {
    return Response.json({ error: "Erreur télémétrie serveur." }, { status: 500, headers: cors });
  }
}

export async function GET(request) {
  const cors = buildCorsHeaders(request, "GET, POST, OPTIONS");
  const url = new URL(request.url, "https://kibangoutv.online");
  if (url.searchParams.get("action") === "auth_meta") {
    return Response.json(
      { ok: true, mfaRequired: isAdminMfaRequired() },
      { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
    );
  }

  if (!isAdminRequest(request)) {
    return Response.json({ error: "Accès réservé à l'administrateur." }, { status: 401, headers: { ...cors, "Cache-Control": "no-store" } });
  }

  const metrics = ["LCP", "FCP", "CLS", "INP", "TTFB", "BUFFER_STALL", "STREAM_ERROR"];
  const summary = {};
  for (const m of metrics) {
    summary[m] = summarizeMetric(m);
  }

  const totalClicks = telemetryEvents.filter((e) => e.metric === "CLICK").length;
  const totalMoves = telemetryEvents.filter((e) => e.metric === "PAGE_VIEW").length;
  const totalPlays = telemetryEvents.filter((e) => e.metric === "PLAY_START").length;
  const totalDownloads = telemetryEvents.filter((e) => e.metric === "DOWNLOAD_CLICK").length;
  const auditLogs = await getAuditLogs(60).catch(() => []);

  return Response.json(
    {
      ok: true,
      totalEvents: telemetryEvents.length,
      activity: { totalClicks, totalMoves, totalPlays, totalDownloads },
      topClicks: topCounts((e) => e.metric === "CLICK", (e) => e.label || e.path, 12),
      topRoutes: topCounts((e) => e.metric === "PAGE_VIEW", (e) => e.path, 12),
      summary,
      recent: telemetryEvents.slice(-50).reverse(),
      auditLogs
    },
    { status: 200, headers: { ...cors, "Cache-Control": "no-store" } }
  );
}
