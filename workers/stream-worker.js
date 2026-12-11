const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const FALLBACK_RENDER_ORIGIN = "https://kibangoutv.onrender.com";

function needsRenderStreamRelay(targetUrl) {
  try {
    const u = new URL(targetUrl);
    if (u.port && u.port !== "80" && u.port !== "443") return true;
    return u.pathname.includes("/sunshine/");
  } catch {
    return false;
  }
}

async function relayStreamViaRender(request, urlObj, cors) {
  const relayHeaders = new Headers(request.headers);
  relayHeaders.delete("host");
  relayHeaders.delete("sec-fetch-site");
  const resp = await fetch(`${FALLBACK_RENDER_ORIGIN}${urlObj.pathname}${urlObj.search}`, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: relayHeaders,
    redirect: "follow"
  });
  const h = new Headers(resp.headers);
  for (const [k, v] of Object.entries(cors)) h.set(k, v);
  return new Response(resp.body, { status: resp.status, headers: h });
}

const ALLOWED_FORWARD_HEADERS = new Set([
  "referer",
  "origin",
  "user-agent",
  "cookie",
  "x-requested-with",
  "accept",
  "accept-language"
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  try {
    const h = new URL(origin).hostname.toLowerCase();
    return (
      h === "kibangoutv.online" ||
      h === "www.kibangoutv.online" ||
      h.endsWith(".kibangoutv.online") ||
      (h.endsWith(".vercel.app") && h.startsWith("kibangoutv")) ||
      (h.endsWith(".pages.dev") && h.includes("kibangou")) ||
      (h.endsWith(".onrender.com") && h.includes("kibangou")) ||
      (h.endsWith(".koyeb.app") && h.includes("kibangou")) ||
      (h.endsWith(".workers.dev") && h.includes("kibangou")) ||
      h === "localhost" ||
      h === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

function buildCorsHeaders(request, methods = "GET, HEAD, POST, OPTIONS") {
  const origin = request.headers.get("origin") || "";
  const allowedOrigin = isAllowedOrigin(origin) ? origin : "https://kibangoutv.online";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, X-Proxy-Headers, X-Requested-With, X-Installation-Token, X-Device-Id",
    "Access-Control-Expose-Headers": "*",
    "Access-Control-Allow-Credentials": "true"
  };
}

function isTrustedRequest(request) {
  const origin = request.headers.get("origin") || "";
  const referer = request.headers.get("referer") || "";
  if (origin && !isAllowedOrigin(origin)) return false;
  if (referer && !isAllowedOrigin(referer)) return false;
  const fetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (fetchSite === "cross-site" && !origin && !referer) {
    // Certains lecteurs <video> ou navigateurs stricts n'envoient ni Origin ni Referer
    const dest = (request.headers.get("sec-fetch-dest") || "").toLowerCase();
    if (dest && dest !== "video" && dest !== "audio" && dest !== "image" && dest !== "empty") {
      return false;
    }
  }
  return true;
}

function unwrapAndNormalizeTarget(rawInput) {
  let target = String(rawInput || "").trim();
  if (!target) return null;
  if (target.includes("/live2/logo/") || target.includes("/live/logo/")) {
    if (!target.startsWith("http")) {
      const logoName = target.split("logo/")[1];
      if (logoName) target = `https://vavoo.top/live2/logo/${logoName}`;
    }
  }
  while (target.includes("/api/proxy?url=") || target.includes("/api/proxy.js?url=")) {
    const parts = target.split(/\/api\/proxy(?:\.js)?\?url=/);
    const lastPart = parts[parts.length - 1];
    try {
      target = decodeURIComponent(lastPart);
    } catch {
      target = lastPart;
    }
  }
  if (target.startsWith("//")) target = "https:" + target;
  return validateTargetUrl(target);
}

function sanitizeDownloadFilename(rawName) {
  const base = String(rawName || "kibangoutv-video.mp4")
    .replace(/[\r\n"\\]/g, "_")
    .replace(/[/:*?<>|]+/g, "_")
    .trim();
  return base.slice(0, 120) || "kibangoutv-video.mp4";
}

function isPrivateOrBlockedHost(hostname) {
  let h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (h.startsWith("::ffff:")) {
    h = h.slice(7);
  }
  if (
    h === "localhost" ||
    h === "localhost.localdomain" ||
    h === "metadata" ||
    h === "metadata.goog" ||
    h === "metadata.google.internal" ||
    h === "instance-data" ||
    h.endsWith(".local") ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa") ||
    h === "::" ||
    h === "::1"
  ) {
    return true;
  }
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true;
  if (/^(127\.|10\.|192\.168\.|0\.|169\.254\.)/.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^198\.(18|19)\./.test(h)) return true;
  if (/^(22[4-9]|23\d|24\d|25[0-5])\./.test(h)) return true;
  if (/^(fe[89ab]|fc|fd|ff)/i.test(h)) return true;
  if (/^(7f|0a|a9fe|c0a8|ac1[0-9a-f])/i.test(h)) return true;
  return false;
}

function validateTargetUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    if (isPrivateOrBlockedHost(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

async function safeWorkerFetch(rawUrl, init = {}, maxRedirects = 4) {
  let current = validateTargetUrl(rawUrl);
  if (!current) throw new Error("Blocked stream URL (SSRF)");
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const res = await fetch(current, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      try { await res.body?.cancel(); } catch {}
      if (!loc || hop === maxRedirects) return res;
      const nextUrl = validateTargetUrl(new URL(loc, current).href);
      if (!nextUrl) throw new Error("Blocked redirect target (SSRF)");
      current = nextUrl;
      continue;
    }
    try { Object.defineProperty(res, "url", { value: current, configurable: true }); } catch {}
    return res;
  }
  throw new Error("Too many redirects");
}

function decodeHeaderToken(parsedUrl) {
  let code = parsedUrl.searchParams.get("h") || "";
  if (!code) {
    const m = parsedUrl.pathname.match(/\/h_([A-Za-z0-9_-]+)/);
    if (m) code = m[1];
  }
  if (!code) return {};
  try {
    const b64 = code.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const jsonStr = atob(padded);
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function extractHCode(parsedUrl) {
  const fromQuery = parsedUrl.searchParams.get("h") || "";
  if (fromQuery) return fromQuery;
  const m = parsedUrl.pathname.match(/\/h_([A-Za-z0-9_-]+)/);
  return m ? m[1] : "";
}

function sanitizeForwardHeaders(headerObj) {
  const headers = new Headers();
  headers.set("User-Agent", DEFAULT_UA);
  if (headerObj && typeof headerObj === "object") {
    for (const [k, v] of Object.entries(headerObj)) {
      const lower = String(k || "").toLowerCase();
      if (ALLOWED_FORWARD_HEADERS.has(lower) && v !== undefined && v !== null) {
        headers.set(lower, String(v).slice(0, 2048));
      }
    }
  }
  return headers;
}

function rewriteM3u8(playlistText, finalUrl, streamBase) {
  const lines = playlistText.split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (trimmed.includes('URI="')) {
        out.push(
          trimmed.replace(/URI="([^"]+)"/g, (match, rawUri) => {
            try {
              const abs = new URL(rawUri, finalUrl).href;
              return `URI="${streamBase}?u=${encodeURIComponent(abs)}"`;
            } catch {
              return match;
            }
          })
        );
      } else {
        out.push(line);
      }
      continue;
    }
    try {
      const abs = new URL(trimmed, finalUrl).href;
      out.push(`${streamBase}?u=${encodeURIComponent(abs)}`);
    } catch {
      out.push(line);
    }
  }
  return out.join("\n");
}

async function handleStream(request, urlObj) {
  const cors = buildCorsHeaders(request, "GET, HEAD, OPTIONS");
  const targetUrl = unwrapAndNormalizeTarget(urlObj.searchParams.get("u") || urlObj.searchParams.get("url"));
  if (!targetUrl) {
    return Response.json({ error: "Invalid or missing public stream URL" }, { status: 400, headers: cors });
  }
  if (needsRenderStreamRelay(targetUrl)) {
    return relayStreamViaRender(request, urlObj, cors);
  }

  const extraHeaders = decodeHeaderToken(urlObj);
  const upstreamHeaders = sanitizeForwardHeaders(extraHeaders);
  const reqRange = request.headers.get("range");
  if (reqRange) upstreamHeaders.set("Range", reqRange);

  const upstreamRes = await safeWorkerFetch(targetUrl, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: upstreamHeaders
  });

  const finalUrl = upstreamRes.url || targetUrl;
  const contentType = (upstreamRes.headers.get("content-type") || "application/octet-stream").toLowerCase();
  const isDownload = urlObj.searchParams.get("dl") === "1" || urlObj.searchParams.get("download") === "1";
  const dlFilename = urlObj.searchParams.get("filename") || "";

  if (request.method === "HEAD") {
    const h = new Headers(cors);
    h.set("Content-Type", contentType);
    if (upstreamRes.headers.get("content-length")) h.set("Content-Length", upstreamRes.headers.get("content-length"));
    if (upstreamRes.headers.get("accept-ranges")) h.set("Accept-Ranges", upstreamRes.headers.get("accept-ranges"));
    return new Response(null, { status: upstreamRes.status === 206 ? 200 : upstreamRes.status, headers: h });
  }

  const isM3u8 =
    !isDownload &&
    (finalUrl.split("?")[0].toLowerCase().endsWith(".m3u8") || contentType.includes("mpegurl"));

  if (isM3u8) {
    const text = await upstreamRes.text();
    if (text.includes("#EXTM3U")) {
      const hCode = extractHCode(urlObj);
      const streamBase = hCode ? `${urlObj.origin}/api/stream/h_${hCode}` : `${urlObj.origin}/api/stream`;
      const rewritten = rewriteM3u8(text, finalUrl, streamBase);
      return new Response(rewritten, {
        status: upstreamRes.status,
        headers: {
          ...cors,
          "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
          "Cache-Control": "no-store"
        }
      });
    }
    return new Response(text, {
      status: upstreamRes.status,
      headers: { ...cors, "Content-Type": contentType, "Cache-Control": "no-store" }
    });
  }

  const outHeaders = new Headers(cors);
  outHeaders.set("Content-Type", contentType);
  outHeaders.set("Cache-Control", "no-store");
  for (const hName of ["content-range", "accept-ranges", "content-length", "content-disposition"]) {
    const val = upstreamRes.headers.get(hName);
    if (val) outHeaders.set(hName, val);
  }
  if (isDownload && !outHeaders.has("content-disposition")) {
    outHeaders.set("Content-Disposition", `attachment; filename="${sanitizeDownloadFilename(dlFilename)}"`);
  }
  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders
  });
}

async function handleProxy(request, urlObj) {
  const cors = buildCorsHeaders(request, "GET, HEAD, POST, OPTIONS");
  let rawTarget = urlObj.searchParams.get("url") || urlObj.searchParams.get("u") || "";
  if (urlObj.pathname.startsWith("/live2/logo/") || urlObj.pathname.startsWith("/live/logo/")) {
    rawTarget = `https://vavoo.top${urlObj.pathname}${urlObj.search}`;
  }
  const targetUrl = unwrapAndNormalizeTarget(rawTarget);
  if (!targetUrl) {
    return Response.json({ error: "Missing or invalid target url" }, { status: 400, headers: cors });
  }

  let parsedCustom = {};
  try {
    const rawH = request.headers.get("x-proxy-headers");
    if (rawH) parsedCustom = JSON.parse(rawH);
  } catch {}

  const upstreamHeaders = sanitizeForwardHeaders(parsedCustom);
  const reqRange = request.headers.get("range");
  if (reqRange) upstreamHeaders.set("Range", reqRange);
  const init = {
    method: request.method,
    headers: upstreamHeaders
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const upstreamRes = await safeWorkerFetch(targetUrl, init);
  const ct = (upstreamRes.headers.get("content-type") || "application/octet-stream").toLowerCase();
  if (ct.includes("mpegurl") || (upstreamRes.url || targetUrl).split("?")[0].toLowerCase().endsWith(".m3u8")) {
    const text = await upstreamRes.text();
    if (text.includes("#EXTM3U")) {
      const rewritten = rewriteM3u8(text, upstreamRes.url || targetUrl, `${urlObj.origin}/api/stream`);
      return new Response(rewritten, {
        status: upstreamRes.status,
        headers: { ...cors, "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8", "Cache-Control": "no-store" }
      });
    }
    return new Response(text, { status: upstreamRes.status, headers: { ...cors, "Content-Type": ct } });
  }

  const outHeaders = new Headers(cors);
  outHeaders.set("Content-Type", ct);
  outHeaders.set("Cache-Control", "no-store");
  outHeaders.set("X-Final-Url", upstreamRes.url || targetUrl);
  for (const hName of ["content-range", "accept-ranges", "content-length"]) {
    const val = upstreamRes.headers.get(hName);
    if (val) outHeaders.set(hName, val);
  }
  return new Response(upstreamRes.body, { status: upstreamRes.status, headers: outHeaders });
}

export default {
  async fetch(request) {
    const urlObj = new URL(request.url);
    const cors = buildCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }
    if (urlObj.pathname === "/health" || urlObj.pathname === "/") {
      return Response.json({ ok: true, service: "kibangou-stream-worker" }, { status: 200, headers: cors });
    }
    if (!isTrustedRequest(request)) {
      return Response.json({ error: "Accès refusé (hotlinking interdit)." }, { status: 403, headers: cors });
    }

    try {
      if (urlObj.pathname.startsWith("/api/stream") || urlObj.pathname.startsWith("/stream")) {
        return await handleStream(request, urlObj);
      }
      if (
        urlObj.pathname.startsWith("/api/proxy") ||
        urlObj.pathname.startsWith("/proxy") ||
        urlObj.pathname.startsWith("/live2/logo/") ||
        urlObj.pathname.startsWith("/live/logo/")
      ) {
        return await handleProxy(request, urlObj);
      }
      return Response.json({ error: "Route introuvable" }, { status: 404, headers: cors });
    } catch (err) {
      return Response.json(
        { error: "Erreur passerelle flux", detail: String(err?.message || err) },
        { status: 502, headers: cors }
      );
    }
  }
};
