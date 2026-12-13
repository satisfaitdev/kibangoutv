import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import {
  buildAdaptiveM3u8,
  buildContentDisposition,
  mergeHeadersCaseInsensitive,
  validatePublicUrlAsync
} from "./_streamUtils.js";
import {
  buildCorsHeaders,
  checkRateLimitAsync,
  isTrustedAppRequest,
  sealOpaqueStreamUrl,
  unsealOpaqueStreamUrl
} from "./_security.js";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const ALLOWED_FORWARD_HEADERS = new Set([
  "referer",
  "origin",
  "user-agent",
  "cookie",
  "x-requested-with",
  "accept",
  "accept-language"
]);

// 2 MiB range window stays safely below Vercel's 4.5 MB Serverless payload cap for MP4 seeking & playback
const STREAM_CHUNK_BYTES = 2 * 1024 * 1024;

// Cache court (2.5s) pour éviter le double aller-retour amont lors du passage Master -> Variante ABR
const M3U8_BURST_TTL_MS = 2500;
const MAX_M3U8_CACHE = 100;
const m3u8Cache = new Map();

function decodeHeaderToken(parsed) {
  let hCode = parsed.searchParams.get("h") || "";
  if (!hCode) {
    const m = parsed.pathname.match(/\/h_([A-Za-z0-9_-]+)/);
    if (m) hCode = m[1];
  }
  if (!hCode) return {};

  try {
    const b64 = hCode.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const obj = JSON.parse(Buffer.from(padded, "base64").toString("utf-8"));
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function buildStreamCorsHeaders(request) {
  return {
    ...buildCorsHeaders(request, "GET, HEAD, OPTIONS"),
    "Access-Control-Expose-Headers": "*"
  };
}

function resolveDownloadContentType(contentType, finalUrl, requestedFilename) {
  const ct = String(contentType || "application/octet-stream").toLowerCase();
  if (ct === "application/octet-stream" || !ct) {
    const check = `${requestedFilename || ""} ${finalUrl || ""}`.split("?")[0].toLowerCase();
    if (check.endsWith(".mp4") || check.endsWith(".m4v")) return "video/mp4";
    if (check.endsWith(".mkv")) return "video/x-matroska";
    if (check.endsWith(".webm")) return "video/webm";
    if (check.endsWith(".ts")) return "video/mp2t";
  }
  return ct;
}

export async function OPTIONS(request) {
  return new Response(null, { status: 204, headers: buildStreamCorsHeaders(request) });
}

export async function HEAD(request) {
  return handleStreamRequest(request, "HEAD");
}

export async function GET(request) {
  return handleStreamRequest(request, "GET");
}

async function handleStreamRequest(request, method) {
  const corsHeaders = buildStreamCorsHeaders(request);
  if (!isTrustedAppRequest(request)) {
    return Response.json(
      { error: "Accès refusé (hotlinking interdit)." },
      { status: 403, headers: corsHeaders }
    );
  }
  const rl = await checkRateLimitAsync(request, "stream", 240, 60_000);
  if (!rl.ok) {
    return Response.json(
      { error: "Trop de requêtes vidéo." },
      { status: 429, headers: { ...corsHeaders, "Retry-After": String(rl.retryAfterSec) } }
    );
  }
  try {
    const parsed = new URL(request.url, "https://kibangoutv.online");
    const itokParam = parsed.searchParams.get("itok") || "";
    const unsealed = itokParam ? unsealOpaqueStreamUrl(itokParam) : null;
    if (itokParam && !unsealed) {
      return Response.json(
        { error: "Jeton de flux expiré ou invalide." },
        { status: 403, headers: corsHeaders }
      );
    }
    const rawTarget = unsealed ? unsealed.url : (parsed.searchParams.get("u") || parsed.searchParams.get("url") || "");
    const targetUrl = await validatePublicUrlAsync(rawTarget);

    if (!targetUrl) {
      return Response.json(
        { error: "Invalid or missing public stream URL" },
        { status: 400, headers: corsHeaders }
      );
    }

    const dlParam = (parsed.searchParams.get("download") || "").trim().toLowerCase();
    const isDownload = dlParam === "1" || dlParam === "true";
    const requestedFilename = parsed.searchParams.get("filename") || "";

    const isIptvLive = /85\.137\.55\.250|stariptv\.me|fhvpnw\.com|c\d+s\.cc|t\d+m\.cc|s\d+s\.cc|j\d+m\.cc|m\d+vn\.cc|w\d+s\.cc|\/live\//i.test(targetUrl);
    const customHeaders = { ...decodeHeaderToken(parsed), ...(unsealed?.headers || {}) };
    const childSealFn = unsealed
      ? (childUrl) => sealOpaqueStreamUrl(childUrl, { headers: unsealed.headers })
      : null;
    const isHakunaCdn = /hakunaymatata\.com|aoneroom\.com|themoviebox\.xyz/i.test(targetUrl);
    const defaultHeaders = {
      "User-Agent": targetUrl.includes("vavoo")
        ? "VAVOO/2.6"
        : (isIptvLive ? "EasyPlay-LiveTV/1.0" : CHROME_UA),
      "Accept": "*/*",
      "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8"
    };
    if (isHakunaCdn) {
      defaultHeaders["Referer"] = "https://themoviebox.xyz/";
    }
    const fetchHeaders = mergeHeadersCaseInsensitive(
      defaultHeaders,
      customHeaders,
      ALLOWED_FORWARD_HEADERS
    );

    const lowerUrlPath = targetUrl.split("?")[0].toLowerCase();
    const isHlsPlaylistHint = lowerUrlPath.endsWith(".m3u8");
    const isTsSegmentHint =
      lowerUrlPath.endsWith(".ts") ||
      lowerUrlPath.endsWith(".m4s") ||
      lowerUrlPath.endsWith(".aac") ||
      lowerUrlPath.endsWith(".key");
    const isMp4Hint = lowerUrlPath.endsWith(".mp4") || lowerUrlPath.endsWith(".mkv") || lowerUrlPath.endsWith(".webm");

    const incomingRange = request.headers.get("range");
    if (isDownload) {
      if (incomingRange) {
        fetchHeaders["Range"] = incomingRange;
      }
    } else if (incomingRange) {
      const byteRangeMatch = !isHlsPlaylistHint && !isTsSegmentHint && /^bytes=(\d+)-(\d*)$/i.exec(incomingRange.trim());
      if (byteRangeMatch) {
        const start = Number(byteRangeMatch[1]);
        const reqEnd = byteRangeMatch[2] ? Number(byteRangeMatch[2]) : Infinity;
        const clampedEnd = Math.max(start, Math.min(reqEnd, start + STREAM_CHUNK_BYTES - 1));
        fetchHeaders["Range"] = `bytes=${start}-${clampedEnd}`;
      } else {
        fetchHeaders["Range"] = incomingRange;
      }
    } else if (
      method !== "HEAD" &&
      !isHlsPlaylistHint &&
      !isTsSegmentHint &&
      (isMp4Hint ||
        lowerUrlPath.includes("cloudatacdn") ||
        lowerUrlPath.includes("mxcontent") ||
        lowerUrlPath.includes("mxdrop") ||
        lowerUrlPath.includes("aoneroom") ||
        lowerUrlPath.includes("movibox"))
    ) {
      fetchHeaders["Range"] = `bytes=0-${STREAM_CHUNK_BYTES - 1}`;
    }

    const q = "";
    const headerCacheKey = `${targetUrl}|${customHeaders.referer || customHeaders.Referer || ""}`;

    // Hit rapide du cache M3U8 sur le passage Master -> Variante
    if (method === "GET" && !isDownload && parsed.searchParams.get("q")) {
      const cachedM3u8 = m3u8Cache.get(headerCacheKey);
      if (cachedM3u8 && Date.now() - cachedM3u8.ts < M3U8_BURST_TTL_MS) {
        const fullStreamBase = buildStreamBaseUrl(request, parsed);
        const rewritten = buildAdaptiveM3u8(cachedM3u8.text, cachedM3u8.finalUrl, fullStreamBase, "", false, childSealFn);
        return new Response(rewritten, {
          status: cachedM3u8.status,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Kibangou-ABR": "passthrough",
            "X-Kibangou-M3U8-Cache": "HIT"
          }
        });
      }
    }

    if (method === "HEAD" && (isTsSegmentHint || isIptvLive)) {
      const fastHead = new Headers(corsHeaders);
      fastHead.set("Content-Type", isHlsPlaylistHint ? "application/vnd.apple.mpegurl; charset=utf-8" : "video/mp2t");
      fastHead.set("Cache-Control", "no-store");
      return new Response(null, { status: 200, headers: fastHead });
    }

    let upstreamRes = await fetchUpstreamWithHttp1Fallback(targetUrl, method, fetchHeaders, request.signal);

    // Some VOD CDNs reject HEAD with 403/405/426/501; fallback to a 1-byte GET probe so download metadata works
    if (method === "HEAD" && (upstreamRes.status === 405 || upstreamRes.status === 501 || upstreamRes.status === 403 || upstreamRes.status === 426)) {
      try { await upstreamRes.body?.cancel(); } catch {}
      const probeHeaders = { ...fetchHeaders, Range: "bytes=0-0" };
      upstreamRes = await fetchUpstreamWithHttp1Fallback(targetUrl, "GET", probeHeaders, request.signal);
      try { await upstreamRes.body?.cancel(); } catch {}
    }

    const finalUrl = upstreamRes.url || targetUrl;
    const rawContentType = (upstreamRes.headers.get("content-type") || "application/octet-stream").toLowerCase();
    const contentType = resolveDownloadContentType(rawContentType, finalUrl, requestedFilename);
    const isHtmlResponse = rawContentType.includes("text/html") || rawContentType.includes("application/xhtml");

    if (isDownload && isHtmlResponse) {
      return Response.json(
        { error: "Upstream returned HTML instead of downloadable video media" },
        { status: 422, headers: corsHeaders }
      );
    }

    if (method === "HEAD") {
      const headHeaders = new Headers(corsHeaders);
      headHeaders.set("Content-Type", contentType);
      const upstreamAcceptRanges = upstreamRes.headers.get("accept-ranges");
      if (upstreamAcceptRanges) {
        headHeaders.set("Accept-Ranges", upstreamAcceptRanges);
      } else if (!isHlsPlaylistHint && !rawContentType.includes("mpegurl")) {
        headHeaders.set("Accept-Ranges", "bytes");
      }

      const contentRange = upstreamRes.headers.get("content-range");
      const totalFromRange = contentRange && /\/(\d+)$/.exec(contentRange)?.[1];
      if (totalFromRange) {
        headHeaders.set("Content-Length", totalFromRange);
      } else if (upstreamRes.headers.get("content-length")) {
        headHeaders.set("Content-Length", upstreamRes.headers.get("content-length"));
      }
      if (isDownload && upstreamRes.ok) {
        headHeaders.set("Content-Disposition", buildContentDisposition(requestedFilename, finalUrl, contentType));
      }
      const outStatus = upstreamRes.status === 206 ? 200 : upstreamRes.status;
      return new Response(null, { status: outStatus, headers: headHeaders });
    }

    const isPlaylistCandidate =
      !isDownload &&
      (isHlsPlaylistHint ||
        finalUrl.split("?")[0].toLowerCase().endsWith(".m3u8") ||
        rawContentType.includes("mpegurl"));

    if (isPlaylistCandidate) {
      const text = await upstreamRes.text();
      if (text.includes("#EXTM3U")) {
        if (!q && upstreamRes.ok && text.includes("#EXT-X-STREAM-INF")) {
          if (m3u8Cache.size >= MAX_M3U8_CACHE) {
            m3u8Cache.delete(m3u8Cache.keys().next().value);
          }
          m3u8Cache.set(headerCacheKey, {
            text,
            finalUrl,
            status: upstreamRes.status,
            ts: Date.now()
          });
        }

        const fullStreamBase = buildStreamBaseUrl(request, parsed);
        const rewritten = buildAdaptiveM3u8(text, finalUrl, fullStreamBase, "", false, childSealFn);
        return new Response(rewritten, {
          status: upstreamRes.status,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
            "X-Kibangou-ABR": "passthrough"
          }
        });
      }

      return new Response(text, {
        status: upstreamRes.status,
        headers: { ...corsHeaders, "Content-Type": rawContentType, "Cache-Control": "no-store" }
      });
    }

    if (isDownload && !upstreamRes.ok && upstreamRes.status !== 206) {
      return Response.json(
        { error: "Flux vidéo indisponible pour téléchargement.", upstreamStatus: upstreamRes.status },
        { status: upstreamRes.status >= 400 ? upstreamRes.status : 502, headers: corsHeaders }
      );
    }

    // Streaming direct zéro-bufferisation pour segments HLS, MP4/MKV et téléchargements
    const outHeaders = new Headers(corsHeaders);
    outHeaders.set("Content-Type", contentType);
    outHeaders.set("Cache-Control", "no-store");
    outHeaders.set("X-Accel-Buffering", "no");

    if (isDownload) {
      outHeaders.set("Content-Disposition", buildContentDisposition(requestedFilename, finalUrl, contentType));
    }

    if (upstreamRes.headers.get("content-range")) {
      outHeaders.set("Content-Range", upstreamRes.headers.get("content-range"));
    }
    const acceptRanges = upstreamRes.headers.get("accept-ranges");
    if (acceptRanges) {
      outHeaders.set("Accept-Ranges", acceptRanges);
    } else if (!isHlsPlaylistHint && !isTsSegmentHint) {
      outHeaders.set("Accept-Ranges", "bytes");
    }
    if (upstreamRes.headers.get("content-length") && !upstreamRes.headers.get("content-encoding")) {
      outHeaders.set("Content-Length", upstreamRes.headers.get("content-length"));
    }
    if (upstreamRes.headers.get("etag")) {
      outHeaders.set("ETag", upstreamRes.headers.get("etag"));
    }
    if (upstreamRes.headers.get("last-modified")) {
      outHeaders.set("Last-Modified", upstreamRes.headers.get("last-modified"));
    }

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders
    });
  } catch (err) {
    if (err?.name === "AbortError" || err?.code === "ECONNRESET") {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    console.error("Kibangou Stream Error:", err);
    return Response.json(
      { error: String(err?.message || err) },
      { status: 502, headers: corsHeaders }
    );
  }
}

function http1RequestOnce(urlStr, method, headers, signal) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      u,
      {
        method,
        headers: { ...headers, Host: u.host, Connection: "close" },
        timeout: 15000
      },
      (res) => resolve(res)
    );
    req.on("timeout", () => req.destroy(new Error("Upstream HTTP/1.1 timeout")));
    req.on("error", reject);
    if (signal) {
      if (signal.aborted) {
        req.destroy(new DOMException("Aborted", "AbortError"));
        return;
      }
      signal.addEventListener("abort", () => req.destroy(new DOMException("Aborted", "AbortError")), { once: true });
    }
    req.end();
  });
}

async function fetchHttp1FollowingRedirects(startUrl, method, headers, signal, maxHops = 5) {
  let cur = await validatePublicUrlAsync(startUrl);
  if (!cur) throw new Error("Blocked stream URL (SSRF)");
  for (let i = 0; i <= maxHops; i++) {
    const res = await http1RequestOnce(cur, method, headers, signal);
    const status = Number(res.statusCode || 502);
    if (status >= 300 && status < 400 && res.headers.location && i < maxHops) {
      res.resume();
      const candidate = new URL(res.headers.location, cur).href;
      const safeNext = await validatePublicUrlAsync(candidate);
      if (!safeNext) throw new Error("Blocked redirect target (SSRF)");
      cur = safeNext;
      continue;
    }
    const hdrs = new Headers();
    for (const [k, v] of Object.entries(res.headers || {})) {
      if (Array.isArray(v)) hdrs.set(k, v.join(", "));
      else if (typeof v === "string") hdrs.set(k, v);
    }
    const body = method === "HEAD" ? null : Readable.toWeb(res);
    return {
      ok: status >= 200 && status < 300,
      status,
      url: cur,
      headers: hdrs,
      body
    };
  }
  throw new Error("Too many redirects");
}

async function fetchUpstreamWithHttp1Fallback(targetUrl, method, fetchHeaders, signal) {
  try {
    let cur = await validatePublicUrlAsync(targetUrl);
    if (!cur) throw new Error("Blocked stream URL (SSRF)");
    for (let hop = 0; hop <= 5; hop++) {
      const res = await fetch(cur, {
        method,
        headers: fetchHeaders,
        redirect: "manual",
        signal
      });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        const loc = res.headers.get("location");
        try { await res.body?.cancel(); } catch {}
        const safeNext = await validatePublicUrlAsync(new URL(loc, cur).href);
        if (!safeNext) throw new Error("Blocked redirect target (SSRF)");
        cur = safeNext;
        continue;
      }
      try { Object.defineProperty(res, "url", { value: cur, configurable: true }); } catch {}
      if (res.status !== 426 && res.status !== 429) {
        return res;
      }
      try { await res.body?.cancel(); } catch {}
      break;
    }
  } catch (err) {
    if (err?.name === "AbortError" || String(err?.message || "").includes("SSRF")) throw err;
  }
  return await fetchHttp1FollowingRedirects(targetUrl, method, fetchHeaders, signal);
}

function buildStreamBaseUrl(request, parsed) {
  const proto = (request.headers.get("x-forwarded-proto") || parsed.protocol.replace(":", "") || "https")
    .split(",")[0]
    .trim();
  const host =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    parsed.host ||
    "kibangoutv.online";

  let hCode = parsed.searchParams.get("h") || "";
  if (!hCode) {
    const m = parsed.pathname.match(/\/h_([A-Za-z0-9_-]+)/);
    if (m) hCode = m[1];
  }
  const streamBasePath = hCode ? `/api/stream/h_${hCode}` : "/api/stream";
  return `${proto}://${host}${streamBasePath}`;
}
