import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ALLOWED_FORWARD_HEADERS = new Set([
  "referer",
  "origin",
  "user-agent",
  "cookie",
  "x-requested-with",
  "accept",
  "accept-language"
]);

const STREAM_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

function isPrivateIp(ipRaw) {
  let ip = String(ipRaw || "").trim().toLowerCase();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  const ver = net.isIP(ip);
  if (ver === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return a >= 224;
  }
  if (ver === 6) {
    return (
      ip === "::" ||
      ip === "::1" ||
      ip.startsWith("fc") ||
      ip.startsWith("fd") ||
      ip.startsWith("fe80:")
    );
  }
  return true;
}

export async function validatePublicUrlAsync(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host === "metadata.google.internal" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    return null;
  }
  if (net.isIP(host)) {
    return isPrivateIp(host) ? null : parsed.href;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => isPrivateIp(r.address))) return null;
  } catch {
    return null;
  }
  return parsed.href;
}

function isAllowedClientHost(rawUrl) {
  if (!rawUrl) return true;
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return (
      h === "kibangoutv.online" ||
      h === "www.kibangoutv.online" ||
      h.endsWith(".kibangoutv.online") ||
      h.endsWith(".kibangoutv.pages.dev") ||
      (h.endsWith(".vercel.app") && h.includes("kibangou")) ||
      (h.endsWith(".netlify.app") && h.includes("kibangou")) ||
      h === "localhost" ||
      h === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

function buildCors(request) {
  const origin = request.headers.get("origin") || "";
  const allowedOrigin = origin && isAllowedClientHost(origin) ? origin : "https://kibangoutv.online";
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range, X-Requested-With",
    "Access-Control-Expose-Headers": "*"
  };
}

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
    const obj = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function mergeHeadersCi(base, overrides) {
  const map = new Map();
  for (const [k, v] of Object.entries(base || {})) {
    if (v !== undefined && v !== null) map.set(k.toLowerCase(), [k, String(v)]);
  }
  for (const [k, v] of Object.entries(overrides || {})) {
    const low = k.toLowerCase();
    if (!ALLOWED_FORWARD_HEADERS.has(low) || v === undefined || v === null) continue;
    map.set(low, [k, String(v)]);
  }
  return Object.fromEntries(map.values());
}

function buildStreamBase(request, parsed) {
  const proto = (request.headers.get("x-forwarded-proto") || parsed.protocol.replace(":", "") || "https")
    .split(",")[0]
    .trim();
  const host = (request.headers.get("x-forwarded-host") || request.headers.get("host") || parsed.host)
    .split(",")[0]
    .trim();
  const m = parsed.pathname.match(/\/h_([A-Za-z0-9_-]+)/);
  const hCode = parsed.searchParams.get("h") || (m ? m[1] : "");
  return `${proto}://${host}${hCode ? `/api/stream/h_${hCode}` : "/api/stream"}`;
}

function rewriteM3u8(text, baseUrl, streamBase) {
  const absUrl = (rel) => {
    try {
      return new URL(rel, baseUrl).href;
    } catch {
      return rel;
    }
  };
  const wrap = (u) => {
    const a = absUrl(u);
    return a.startsWith("http") ? `${streamBase}?u=${encodeURIComponent(a)}` : a;
  };
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => {
      const tr = line.trim();
      if (!tr) return line;
      if (tr.startsWith("#")) return line.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrap(u)}"`);
      return wrap(tr);
    })
    .join("\n");
}

function fetchHttp1(targetUrl, method, headers, signal) {
  return new Promise((resolve, reject) => {
    let cur = targetUrl;
    let redirects = 0;
    const run = () => {
      const u = new URL(cur);
      const client = u.protocol === "http:" ? http : https;
      const req = client.request(
        u,
        { method, headers },
        async (res) => {
          const st = res.statusCode || 502;
          const loc = res.headers.location;
          if (st >= 300 && st < 400 && loc && redirects < MAX_REDIRECTS) {
            res.resume();
            redirects++;
            const nextSafe = await validatePublicUrlAsync(new URL(loc, cur).href);
            if (!nextSafe) return reject(new Error("Blocked redirect target"));
            cur = nextSafe;
            return run();
          }
          const outHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) outHeaders.set(k, Array.isArray(v) ? v.join(", ") : String(v));
          }
          const body = method === "HEAD" ? null : Readable.toWeb(res);
          const out = new Response(body, { status: st, headers: outHeaders });
          try { Object.defineProperty(out, "url", { value: cur, configurable: true }); } catch {}
          resolve(out);
        }
      );
      req.setTimeout(15000, () => req.destroy(new Error("Upstream timeout")));
      if (signal) {
        if (signal.aborted) req.destroy(new Error("Aborted"));
        else signal.addEventListener("abort", () => req.destroy(new Error("Aborted")), { once: true });
      }
      req.on("error", reject);
      req.end();
    };
    run();
  });
}

async function fetchUpstream(targetUrl, method, headers, signal) {
  let cur = targetUrl;
  for (let i = 0; i < MAX_REDIRECTS; i++) {
    try {
      const res = await fetch(cur, { method, headers, redirect: "manual", signal });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        try { await res.body?.cancel(); } catch {}
        const nextSafe = await validatePublicUrlAsync(new URL(loc, cur).href);
        if (!nextSafe) throw new Error("Blocked redirect target");
        cur = nextSafe;
        continue;
      }
      try { Object.defineProperty(res, "url", { value: cur, configurable: true }); } catch {}
      if (res.status !== 426 && res.status !== 429) return res;
      try { await res.body?.cancel(); } catch {}
      break;
    } catch (err) {
      if (String(err?.message || "").includes("Blocked redirect")) throw err;
      break;
    }
  }
  return fetchHttp1(cur, method, headers, signal);
}

export async function handleRelayRequest(request) {
  const cors = buildCors(request);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: cors });
  }
  const originHdr = request.headers.get("origin") || "";
  const refererHdr = request.headers.get("referer") || "";
  if ((originHdr && !isAllowedClientHost(originHdr)) || (refererHdr && !isAllowedClientHost(refererHdr))) {
    return Response.json({ error: "Forbidden origin" }, { status: 403, headers: cors });
  }

  try {
    const parsed = new URL(request.url, "https://kibangoutv.online");
    const rawTarget = parsed.searchParams.get("u") || parsed.searchParams.get("url") || "";
    const targetUrl = await validatePublicUrlAsync(rawTarget);
    if (!targetUrl) {
      return Response.json({ error: "Missing or invalid public stream URL" }, { status: 400, headers: cors });
    }

    const customHdrs = decodeHeaderToken(parsed);
    const isHakunaCdn = /hakunaymatata\.com|aoneroom\.com|themoviebox\.xyz|moviebox01\.com|filmboom\.top/i.test(targetUrl);
    const defaultHdrs = {
      "User-Agent": CHROME_UA,
      "Accept": "*/*",
      "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
      ...(isHakunaCdn ? { Referer: "https://themoviebox.xyz/" } : {})
    };
    const fetchHeaders = mergeHeadersCi(defaultHdrs, customHdrs);

    const lowerPath = targetUrl.split("?")[0].toLowerCase();
    const isHls = lowerPath.endsWith(".m3u8");
    const isTs = /\.(?:ts|m4s|aac|key)$/.test(lowerPath);
    const incomingRange = request.headers.get("range");
    if (incomingRange) {
      const m = !isHls && !isTs && /^bytes=(\d+)-(\d*)$/i.exec(incomingRange.trim());
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : Infinity;
        fetchHeaders["Range"] = `bytes=${start}-${Math.max(start, Math.min(end, start + STREAM_CHUNK_BYTES - 1))}`;
      } else {
        fetchHeaders["Range"] = incomingRange;
      }
    } else if (request.method !== "HEAD" && !isHls && !isTs && (/\.(?:mp4|mkv|webm|m4v)$/.test(lowerPath) || isHakunaCdn)) {
      fetchHeaders["Range"] = `bytes=0-${STREAM_CHUNK_BYTES - 1}`;
    }

    let upstream = await fetchUpstream(targetUrl, request.method, fetchHeaders, request.signal);
    if (request.method === "HEAD" && [403, 405, 426, 501].includes(upstream.status)) {
      try { await upstream.body?.cancel(); } catch {}
      upstream = await fetchUpstream(targetUrl, "GET", { ...fetchHeaders, Range: "bytes=0-0" }, request.signal);
      try { await upstream.body?.cancel(); } catch {}
    }

    const finalUrl = upstream.url || targetUrl;
    const rawCt = (upstream.headers.get("content-type") || "application/octet-stream").toLowerCase();
    const isM3u8 = finalUrl.split("?")[0].toLowerCase().endsWith(".m3u8") || rawCt.includes("mpegurl");

    if (request.method === "HEAD") {
      const h = new Headers(cors);
      h.set("Content-Type", rawCt);
      h.set("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
      const cr = upstream.headers.get("content-range");
      const tot = cr && /\/(\d+)$/.exec(cr)?.[1];
      if (tot) h.set("Content-Length", tot);
      else if (upstream.headers.get("content-length")) h.set("Content-Length", upstream.headers.get("content-length"));
      h.set("Cache-Control", "no-store");
      return new Response(null, { status: upstream.status === 206 ? 200 : upstream.status, headers: h });
    }

    if (isM3u8) {
      const txt = await upstream.text();
      if (txt.includes("#EXTM3U")) {
        const rewritten = rewriteM3u8(txt, finalUrl, buildStreamBase(request, parsed));
        return new Response(rewritten, {
          status: upstream.status,
          headers: {
            ...cors,
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Cache-Control": "no-store"
          }
        });
      }
      return new Response(txt, { status: upstream.status, headers: { ...cors, "Content-Type": rawCt, "Cache-Control": "no-store" } });
    }

    const outHdrs = new Headers(cors);
    outHdrs.set("Content-Type", rawCt);
    outHdrs.set("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    outHdrs.set("Cache-Control", "no-store");
    if (upstream.headers.get("content-length")) outHdrs.set("Content-Length", upstream.headers.get("content-length"));
    if (upstream.headers.get("content-range")) outHdrs.set("Content-Range", upstream.headers.get("content-range"));
    return new Response(upstream.body, { status: upstream.status, headers: outHdrs });
  } catch (err) {
    return Response.json({ error: String(err?.message || "Relay error") }, { status: 502, headers: cors });
  }
}
